import type { DecodeHintType as Hint } from "@zxing/library";

type Reading = { value: string; format: string };
type NativeDetector = { detect(input: HTMLCanvasElement): Promise<{ rawValue: string; format: string }[]> };
type NativeConstructor = { new(options: { formats: string[] }): NativeDetector; getSupportedFormats(): Promise<string[]> };

export function validGTIN(text: string) {
  if (!/^(?:[0-9]{8}|[0-9]{12,14})$/.test(text) || /^0+$/.test(text)) return false;
  return Array.from(text).reduce((sum, digit, index) => sum + Number(digit) * ((text.length - index) % 2 ? 1 : 3), 0) % 10 === 0;
}

function expandUPCE(value: string) {
  if (!/^[01][0-9]{7}$/.test(value)) return "";
  const [system, a, b, c, d, e, last, check] = value;
  const middle = last <= "2" ? a+b+last+"0000"+c+d+e :
    last === "3" ? a+b+c+"00000"+d+e :
    last === "4" ? a+b+c+d+"00000"+e : a+b+c+d+e+"0000"+last;
  return system + middle + check;
}

export function productCode(raw: string, format = "") {
  const value = raw.trim();
  const compact = value.replace(/[\s\-]/g, "");
  const digits = /^(?:[0-9]{8}|[0-9]{12,14})$/.test(compact) ? compact
    : value.match(/^https?:\/\/[^/]+(?:\/[^/?#]+)*\/01\/([0-9]{14})(?=[/?#]|$)/i)?.[1]
      ?? value.match(/^(?:\][a-z][0-9])?\x1d?(?:\(01\)|01)([0-9]{14})(?=\([0-9]+\)|[0-9]{2}|\x1d|$)/i)?.[1]
      ?? value.match(/^https?:\/\/(?:[a-z0-9-]+\.)*openfoodfacts\.org\/product\/([0-9]{8}|[0-9]{12,14})(?=[/?#]|$)/i)?.[1];
  if (!digits) return undefined;
  if (format !== "upc_e" && validGTIN(digits)) return digits;
  const expanded = format === "upc_e" || (!format && digits.length === 8) ? expandUPCE(digits) : "";
  return validGTIN(expanded) ? expanded : undefined;
}

const formatNames = ["ean_13", "ean_8", "upc_a", "upc_e", "itf", "data_matrix", "qr_code", "code_128"];
const pause = () => new Promise<void>((done) => window.setTimeout(done, 0));

export async function makeBarcodeReader() {
  const Native = (window as Window & { BarcodeDetector?: NativeConstructor }).BarcodeDetector;
  let native: NativeDetector | undefined;
  try {
    const formats = (await Native?.getSupportedFormats())?.filter((format) => formatNames.includes(format));
    if (Native && formats?.length) native = new Native({ formats });
  } catch { /* ZXing remains available. */ }
  const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
    import("@zxing/browser"), import("@zxing/library"),
  ]);
  const options = new Map<Hint, unknown>();
  options.set(DecodeHintType.POSSIBLE_FORMATS, formatNames.map((name) => BarcodeFormat[name.toUpperCase() as keyof typeof BarcodeFormat]));
  options.set(DecodeHintType.TRY_HARDER, true);
  const reader = new BrowserMultiFormatReader(options);
  return async (canvas: HTMLCanvasElement, preprocess = false): Promise<Reading | undefined> => {
    if (native && !preprocess) {
      try {
        const readings = await native.detect(canvas);
        const found = readings.find((item) => productCode(item.rawValue, item.format));
        if (found) return { value: found.rawValue, format: found.format };
      } catch { /* Retry this image with ZXing. */ }
    }
    try {
      const result = reader.decodeFromCanvas(canvas);
      return { value: result.getText(), format: BarcodeFormat[result.getBarcodeFormat()].toLowerCase() };
    } catch { return undefined; }
  };
}

export function paintBarcode(
  canvas: HTMLCanvasElement, input: CanvasImageSource, width: number, height: number,
  crop: boolean, maximum: number, rotate = 0, contrast = false,
) {
  const sourceWidth = crop ? width * .92 : width;
  const sourceHeight = crop ? height * .48 : height;
  const scale = Math.min(1, maximum / Math.max(sourceWidth, sourceHeight));
  const w = Math.max(1, Math.round(sourceWidth * scale));
  const h = Math.max(1, Math.round(sourceHeight * scale));
  const sideways = rotate % 2 === 1;
  canvas.width = sideways ? h : w;
  canvas.height = sideways ? w : h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Не удалось обработать изображение.");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rotate * Math.PI / 2);
  if (contrast) ctx.filter = "grayscale(1) contrast(1.75)";
  ctx.drawImage(input, (width-sourceWidth)/2, (height-sourceHeight)/2, sourceWidth, sourceHeight, -w/2, -h/2, w, h);
}

export async function barcodeFromPhoto(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const reader = await makeBarcodeReader();
  const canvas = document.createElement("canvas");
  for (const [crop, turn, contrast] of [
    [false, 0, false], [true, 0, false], [false, 1, false],
    [true, 0, true], [false, 0, true], [false, 2, false], [false, 3, true],
  ] as const) {
    await pause();
    paintBarcode(canvas, image, image.naturalWidth, image.naturalHeight, crop, 2000, turn, contrast);
    const reading = await reader(canvas, contrast || turn !== 0);
    const code = reading && productCode(reading.value, reading.format);
    if (code) return code;
  }
  throw new Error("Товарный код не прочитался. Сними полосы крупно, без бликов, или введи цифры с упаковки.");
}
