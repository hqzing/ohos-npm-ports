use std::sync::OnceLock;

use image::{DynamicImage, Rgb, RgbImage};
use napi::bindgen_prelude::{Either, Uint8Array};
use ocrs::{ImageSource, OcrEngine, OcrEngineParams, TextItem};
use rten::Model;

use crate::{OcrError, OcrLine, OcrOutput, normalized_bounding_box};

// NPMBUILD verifies and copies the ocrs models next to this file before
// compiling. Embedding them in the addon keeps installed packages offline and
// self-contained.
static DETECTION_MODEL: &[u8] = include_bytes!("../assets/text-detection.onnx");
static RECOGNITION_MODEL: &[u8] = include_bytes!("../assets/text-recognition.onnx");
static ENGINE: OnceLock<Result<OcrEngine, String>> = OnceLock::new();

fn engine() -> Result<&'static OcrEngine, OcrError> {
  ENGINE
    .get_or_init(|| {
      let detection_model = Model::load_static_slice(DETECTION_MODEL)
        .map_err(|err| format!("failed to load text detection model: {err}"))?;
      let recognition_model = Model::load_static_slice(RECOGNITION_MODEL)
        .map_err(|err| format!("failed to load text recognition model: {err}"))?;
      OcrEngine::new(OcrEngineParams {
        detection_model: Some(detection_model),
        recognition_model: Some(recognition_model),
        ..Default::default()
      })
      .map_err(|err| format!("failed to create OCR engine: {err}"))
    })
    .as_ref()
    .map_err(|err| OcrError::ErrorWithDesc(format!("OpenHarmony OCR initialization failed: {err}")))
}

fn decode_image(image: Either<String, Uint8Array>) -> Result<DynamicImage, OcrError> {
  let bytes = match image {
    Either::A(path) => std::fs::read(&path)
      .map_err(|err| OcrError::ErrorWithDesc(format!("Failed to read image {path}: {err}")))?,
    Either::B(data) => data.as_ref().to_vec(),
  };
  image::load_from_memory(&bytes)
    .map_err(|err| OcrError::ErrorWithDesc(format!("Failed to decode image: {err}")))
}

fn composite_on_white(image: DynamicImage) -> RgbImage {
  let rgba = image.to_rgba8();
  let mut rgb = RgbImage::new(rgba.width(), rgba.height());
  for (x, y, pixel) in rgba.enumerate_pixels() {
    let alpha = u32::from(pixel[3]);
    let blend = |channel: u8| -> u8 {
      ((u32::from(channel) * alpha + 255 * (255 - alpha) + 127) / 255) as u8
    };
    rgb.put_pixel(
      x,
      y,
      Rgb([blend(pixel[0]), blend(pixel[1]), blend(pixel[2])]),
    );
  }
  rgb
}

pub(crate) fn perform_ocr(
  image: Either<String, Uint8Array>,
  _accuracy: crate::OcrAccuracy,
  _preferred_langs: Vec<String>,
) -> std::result::Result<OcrOutput, OcrError> {
  let engine = engine()?;
  let decoded = decode_image(image)?;
  let rgb = if decoded.color().has_alpha() {
    composite_on_white(decoded)
  } else {
    decoded.to_rgb8()
  };
  let (width, height) = rgb.dimensions();
  let source = ImageSource::from_bytes(rgb.as_raw(), (width, height))
    .map_err(|err| OcrError::ErrorWithDesc(format!("Failed to prepare OCR input: {err}")))?;
  let input = engine
    .prepare_input(source)
    .map_err(|err| OcrError::ErrorWithDesc(format!("Failed to prepare OCR input: {err}")))?;
  let word_rects = engine
    .detect_words(&input)
    .map_err(|err| OcrError::ErrorWithDesc(format!("Text detection failed: {err}")))?;
  let line_rects = engine.find_text_lines(&input, &word_rects);
  let recognized_lines = engine
    .recognize_text(&input, &line_rects)
    .map_err(|err| OcrError::ErrorWithDesc(format!("Text recognition failed: {err}")))?;

  let width_f = f64::from(width.max(1));
  let height_f = f64::from(height.max(1));
  let mut text = String::new();
  let mut lines = Vec::new();
  for line in recognized_lines.into_iter().flatten() {
    let line_text = line.to_string();
    if line_text.trim().is_empty() {
      continue;
    }
    let rect = line.bounding_rect();
    let left = f64::from(rect.left()) / width_f;
    let top = f64::from(rect.top()) / height_f;
    let right = f64::from(rect.left() + rect.width()) / width_f;
    let bottom = f64::from(rect.top() + rect.height()) / height_f;
    let Some(bounding_box) = normalized_bounding_box(left, top, right, bottom) else {
      continue;
    };
    if !text.is_empty() {
      text.push('\n');
    }
    text.push_str(&line_text);
    lines.push(OcrLine {
      text: line_text,
      confidence: 1.0,
      bounding_box,
    });
  }

  if lines.is_empty() {
    return Err(OcrError::NoTextRecognized);
  }

  Ok(OcrOutput {
    text,
    confidence: 1.0,
    lines,
  })
}
