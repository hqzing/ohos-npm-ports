use std::collections::HashMap;
use std::ffi::c_void;
use std::fmt::Write as _;
use std::fs;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::Duration;

const SIGKILL: i32 = 9;
const F_SETFD: i32 = 2;
const FD_CLOEXEC: i32 = 1;
const PR_SET_NAME: i32 = 15;
const WNOHANG: i32 = 1;
const EINTR: i32 = 4;
const KEEPER_NAME: &str = "winjob-keeper";
const MAX_TRACKED_PIDS: usize = 2048;

extern "C" {
  fn __errno_location() -> *mut i32;
  fn pipe(fds: *mut i32) -> i32;
  fn fork() -> i32;
  fn read(fd: i32, buf: *mut c_void, count: usize) -> isize;
  fn write(fd: i32, buf: *const c_void, count: usize) -> isize;
  fn close(fd: i32) -> i32;
  fn kill(pid: i32, sig: i32) -> i32;
  fn setsid() -> i32;
  fn prctl(option: i32, ...) -> i32;
  fn waitpid(pid: i32, status: *mut i32, options: i32) -> i32;
  fn fcntl(fd: i32, cmd: i32, ...) -> i32;
  fn _exit(status: i32) -> !;
}

#[derive(Clone, Copy)]
struct ProcInfo {
  ppid: u32,
  starttime: u64,
}

struct Helper {
  write_fd: i32,
  pid: i32,
}

struct State {
  members: HashMap<u32, u64>,
  helper: Option<Helper>,
  closed: bool,
}

pub struct JobHandle {
  shared: Arc<Mutex<State>>,
  stop: Arc<AtomicBool>,
  worker: Option<JoinHandle<()>>,
  kill_on_close: bool,
}

impl JobHandle {
  pub fn create(kill_on_close: bool, _allow_breakaway: bool) -> io::Result<Self> {
    let helper = if kill_on_close {
      Some(spawn_helper()?)
    } else {
      None
    };
    let shared = Arc::new(Mutex::new(State {
      members: HashMap::new(),
      helper,
      closed: false,
    }));
    let stop = Arc::new(AtomicBool::new(false));
    let monitor_shared = Arc::clone(&shared);
    let monitor_stop = Arc::clone(&stop);
    let worker = match thread::Builder::new()
      .name("win-job-monitor".into())
      .spawn(move || monitor(monitor_shared, monitor_stop))
    {
      Ok(worker) => worker,
      Err(error) => {
        let mut state = lock_state(&shared);
        if let Some(helper) = state.helper.take() {
          unsafe {
            close(helper.write_fd);
            kill(helper.pid, SIGKILL);
            waitpid(helper.pid, std::ptr::null_mut(), 0);
          }
        }
        return Err(error);
      }
    };
    Ok(Self {
      shared,
      stop,
      worker: Some(worker),
      kill_on_close,
    })
  }

  pub fn assign(&self, pid: u32) -> io::Result<()> {
    if pid == 0 || pid > i32::MAX as u32 {
      return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid pid"));
    }
    let info = read_proc_info(pid)
      .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "process is not running"))?;
    let mut state = lock_state(&self.shared);
    if state.closed {
      return Err(io::Error::new(io::ErrorKind::BrokenPipe, "job is closed"));
    }
    if let Some(helper) = state.helper.as_ref() {
      if helper.pid == pid as i32 {
        return Err(io::Error::new(
          io::ErrorKind::InvalidInput,
          "cannot assign internal job keeper",
        ));
      }
    }
    state.members.insert(pid, info.starttime);
    refresh_members(&mut state);
    send_snapshot(&mut state);
    Ok(())
  }

  pub fn terminate(&self, _exit_code: u32) -> io::Result<()> {
    let mut state = lock_state(&self.shared);
    if state.closed {
      return Err(io::Error::new(io::ErrorKind::BrokenPipe, "job is closed"));
    }
    kill_members(&mut state);
    send_snapshot(&mut state);
    Ok(())
  }

  pub fn pids(&self) -> io::Result<Vec<u32>> {
    let mut state = lock_state(&self.shared);
    if state.closed {
      return Err(io::Error::new(io::ErrorKind::BrokenPipe, "job is closed"));
    }
    refresh_members(&mut state);
    send_snapshot(&mut state);
    let mut ids: Vec<u32> = state.members.keys().copied().collect();
    ids.sort_unstable();
    Ok(ids)
  }

  pub fn close(self) -> io::Result<()> {
    self.stop.store(true, Ordering::SeqCst);
    if let Some(worker) = self.worker {
      let _ = worker.join();
    }
    let mut state = lock_state(&self.shared);
    if state.closed {
      return Ok(());
    }
    if self.kill_on_close {
      kill_members(&mut state);
    }
    state.members.clear();
    if let Some(helper) = state.helper.take() {
      unsafe {
        close(helper.write_fd);
      }
      reap_helper(helper.pid);
    }
    state.closed = true;
    Ok(())
  }
}

fn lock_state(shared: &Arc<Mutex<State>>) -> MutexGuard<'_, State> {
  match shared.lock() {
    Ok(guard) => guard,
    Err(poisoned) => poisoned.into_inner(),
  }
}

fn monitor(shared: Arc<Mutex<State>>, stop: Arc<AtomicBool>) {
  loop {
    if stop.load(Ordering::SeqCst) {
      return;
    }
    {
      let mut state = lock_state(&shared);
      if state.closed {
        return;
      }
      refresh_members(&mut state);
      send_snapshot(&mut state);
    }
    for _ in 0..10 {
      if stop.load(Ordering::SeqCst) {
        return;
      }
      thread::sleep(Duration::from_millis(5));
    }
  }
}

fn spawn_helper() -> io::Result<Helper> {
  let mut fds = [0i32; 2];
  if unsafe { pipe(fds.as_mut_ptr()) } != 0 {
    return Err(io::Error::last_os_error());
  }
  let pid = unsafe { fork() };
  if pid < 0 {
    let error = io::Error::last_os_error();
    unsafe {
      close(fds[0]);
      close(fds[1]);
    }
    return Err(error);
  }
  if pid == 0 {
    unsafe {
      keeper_loop(fds[0]);
    }
  }
  unsafe {
    close(fds[0]);
    fcntl(fds[1], F_SETFD, FD_CLOEXEC);
  }
  Ok(Helper {
    write_fd: fds[1],
    pid,
  })
}

unsafe fn keeper_loop(read_fd: i32) -> ! {
  setsid();
  let name = b"winjob-keeper\0";
  prctl(PR_SET_NAME, name.as_ptr());
  let mut fd = 0i32;
  while fd < 4096 {
    if fd != read_fd {
      close(fd);
    }
    fd += 1;
  }
  let mut current = [0i32; MAX_TRACKED_PIDS];
  let mut current_len = 0usize;
  let mut pending = [0i32; MAX_TRACKED_PIDS];
  let mut pending_len = 0usize;
  let mut number = 0i32;
  let mut in_number = false;
  let mut buffer = [0u8; 1024];
  loop {
    let count = read(read_fd, buffer.as_mut_ptr().cast::<c_void>(), buffer.len());
    if count > 0 {
      let mut index = 0usize;
      while index < count as usize {
        let byte = buffer[index];
        if byte >= b'0' && byte <= b'9' {
          number = number
            .saturating_mul(10)
            .saturating_add((byte - b'0') as i32);
          in_number = true;
        } else {
          if in_number {
            if number > 0 && pending_len < MAX_TRACKED_PIDS {
              pending[pending_len] = number;
              pending_len += 1;
            }
            number = 0;
            in_number = false;
          }
          if byte == b'\n' {
            current_len = pending_len;
            let mut keep = 0usize;
            while keep < current_len {
              current[keep] = pending[keep];
              keep += 1;
            }
            pending_len = 0;
          }
        }
        index += 1;
      }
      continue;
    }
    if count < 0 {
      let error_number = *__errno_location();
      if error_number == EINTR {
        continue;
      }
    }
    break;
  }
  let mut index = 0usize;
  while index < current_len {
    if current[index] > 0 {
      kill(current[index], SIGKILL);
    }
    index += 1;
  }
  index = 0;
  while index < pending_len {
    if pending[index] > 0 {
      kill(pending[index], SIGKILL);
    }
    index += 1;
  }
  _exit(0)
}

fn reap_helper(pid: i32) {
  let mut status = 0i32;
  let mut attempts = 0usize;
  loop {
    let result = unsafe { waitpid(pid, &mut status, WNOHANG) };
    if result == pid || result < 0 {
      return;
    }
    attempts += 1;
    if attempts >= 200 {
      unsafe {
        kill(pid, SIGKILL);
        waitpid(pid, &mut status, 0);
      }
      return;
    }
    thread::sleep(Duration::from_millis(5));
  }
}

fn read_proc_info(pid: u32) -> Option<ProcInfo> {
  if pid == 0 {
    return None;
  }
  let text = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
  let close_paren = text.rfind(')')?;
  let rest = text.get(close_paren + 1..)?;
  let parts: Vec<&str> = rest.split_whitespace().collect();
  if parts.len() < 20 {
    return None;
  }
  let state = *parts[0].as_bytes().first()?;
  if state == b'Z' || state == b'X' || state == b'x' {
    return None;
  }
  let ppid = parts[1].parse::<u32>().ok()?;
  let starttime = parts[19].parse::<u64>().ok()?;
  Some(ProcInfo { ppid, starttime })
}

fn is_keeper_process(pid: u32) -> bool {
  fs::read_to_string(format!("/proc/{pid}/comm"))
    .map(|name| name.trim() == KEEPER_NAME)
    .unwrap_or(false)
}

fn read_process_table(skip_pid: Option<i32>) -> HashMap<u32, ProcInfo> {
  let mut table = HashMap::new();
  let entries = match fs::read_dir("/proc") {
    Ok(entries) => entries,
    Err(_) => return table,
  };
  for entry in entries.flatten() {
    let file_name = entry.file_name();
    let pid = match file_name.to_str().and_then(|value| value.parse::<u32>().ok()) {
      Some(pid) => pid,
      None => continue,
    };
    if skip_pid == Some(pid as i32) || is_keeper_process(pid) {
      continue;
    }
    if let Some(info) = read_proc_info(pid) {
      table.insert(pid, info);
    }
  }
  table
}

fn refresh_members(state: &mut State) {
  let skip_pid = state.helper.as_ref().map(|helper| helper.pid);
  let table = read_process_table(skip_pid);
  let mut live: HashMap<u32, u64> = HashMap::new();
  for (&pid, &starttime) in &state.members {
    if let Some(info) = table.get(&pid) {
      if info.starttime == starttime {
        live.insert(pid, starttime);
      }
    }
  }
  let mut changed = true;
  while changed {
    changed = false;
    for (&pid, info) in &table {
      if live.contains_key(&pid) || info.ppid == 0 {
        continue;
      }
      if live.contains_key(&info.ppid) {
        live.insert(pid, info.starttime);
        changed = true;
      }
    }
  }
  state.members = live;
}

fn send_snapshot(state: &mut State) {
  let helper = match state.helper.as_ref() {
    Some(helper) => helper,
    None => return,
  };
  let mut pids: Vec<u32> = state.members.keys().copied().collect();
  pids.sort_unstable();
  let mut line = String::new();
  for pid in pids {
    let _ = write!(&mut line, "{pid} ");
  }
  line.push('\n');
  let _ = write_fd_all(helper.write_fd, line.as_bytes());
}

fn write_fd_all(fd: i32, mut data: &[u8]) -> io::Result<()> {
  while !data.is_empty() {
    let count = unsafe { write(fd, data.as_ptr().cast::<c_void>(), data.len()) };
    if count > 0 {
      data = &data[count as usize..];
    } else if count < 0 {
      let error = io::Error::last_os_error();
      if error.kind() == io::ErrorKind::Interrupted {
        continue;
      }
      return Err(error);
    } else {
      return Err(io::Error::new(io::ErrorKind::WriteZero, "short write"));
    }
  }
  Ok(())
}

fn kill_members(state: &mut State) {
  for _ in 0..100 {
    refresh_members(state);
    if state.members.is_empty() {
      return;
    }
    let targets: Vec<(u32, u64)> = state
      .members
      .iter()
      .map(|(&pid, &starttime)| (pid, starttime))
      .collect();
    for (pid, starttime) in targets {
      if let Some(info) = read_proc_info(pid) {
        if info.starttime == starttime && !is_keeper_process(pid) {
          unsafe {
            kill(pid as i32, SIGKILL);
          }
        }
      }
    }
    thread::sleep(Duration::from_millis(5));
  }
  refresh_members(state);
}
