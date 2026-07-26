export function countTextLines(content: string): number {
  return content.length === 0
    ? 0
    : content.split(/\r\n|\r|\n/).length;
}
