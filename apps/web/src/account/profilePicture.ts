export const pictureTypes = ["image/png", "image/jpeg", "image/webp"];
const size = 128;

function loadPicture(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That image could not be opened. Choose a different picture."));
    image.src = src;
  });
}

function readPicture(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("That image could not be read. Choose a different picture."));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

export async function profilePicture(file: File): Promise<string> {
  if (!pictureTypes.includes(file.type) || !file.size || file.size > 8 * 1024 * 1024) {
    throw new Error("Choose a PNG, JPEG, or WebP image up to 8 MB.");
  }
  const image = await loadPicture(await readPicture(file));
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  if (!side || Math.max(image.naturalWidth, image.naturalHeight) > 12_000) throw new Error("Choose a smaller picture.");
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not prepare the picture.");
  context.drawImage(
    image,
    (image.naturalWidth - side) / 2,
    (image.naturalHeight - side) / 2,
    side,
    side,
    0,
    0,
    size,
    size,
  );
  const prefix = "data:image/png;base64,";
  const data = canvas.toDataURL("image/png");
  if (!data.startsWith(prefix)) throw new Error("This browser could not prepare the picture.");
  return data.slice(prefix.length);
}
