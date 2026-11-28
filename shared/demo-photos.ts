// The model and the revision API only need the placement markers. The downloaded
// document keeps the actual image bytes in its own generated stylesheet.
export function withoutBundledPhotoData(html: string): string {
  return html.replace(/<style data-vis-photos="">[\s\S]*?<\/style>/gi, '');
}

export function withoutPhotoData(html: string): string {
  return withoutBundledPhotoData(html).replace(/<style data-vis-public-photo="commons-[a-f0-9]{16}">[\s\S]*?<\/style>/gi, '');
}
