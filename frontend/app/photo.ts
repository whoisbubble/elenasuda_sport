export async function preparePhoto(file: File, kind: "meal" | "avatar" | "label"): Promise<string> {
  if (file.size > 20_000_000) throw new Error("Выберите фото размером до 20 МБ.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error("Выберите фото JPEG, PNG или WebP."); });
    const avatar = kind === "avatar";
    const crop = Math.min(image.naturalWidth, image.naturalHeight);
    const edge = kind === "label" ? 1600 : 1200;
    const ratio = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = avatar ? 192 : Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = avatar ? 192 : Math.max(1, Math.round(image.naturalHeight * ratio));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Не удалось обработать фото.");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);

    if (avatar) {
      const x = (image.naturalWidth - crop) / 2;
      const y = (image.naturalHeight - crop) / 2;
      context.drawImage(image, x, y, crop, crop, 0, 0, canvas.width, canvas.height);
    } else {
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    }
    const jpeg = canvas.toDataURL("image/jpeg", 0.8);
    return kind === "label" && jpeg.length > 1_600_023 ? canvas.toDataURL("image/jpeg", 0.62) : jpeg;
  } finally {
    URL.revokeObjectURL(url);
  }
}
