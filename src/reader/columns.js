// The column gap equals both page insets together (see .reader.page-mode).
// The screen may contain several columns. Start with the one containing
// the destination, then turn whole screens relative to that column.
export function columnLayout(reader, style = getComputedStyle(reader)) {
  const width = Math.max(1,reader.clientWidth);
  const minimum = parseFloat(style.columnWidth) + parseFloat(style.columnGap);
  const count = minimum > 0 ? Math.max(1,Math.floor(width / minimum)) : 1;
  const step = width / count;
  return {
    start(position) {
      return Math.floor(position / step) * step;
    },
    turn(direction) {
      // Chrome rounds scrollLeft to a device pixel, including for thirds.
      const current = reader.scrollLeft / step;
      const nearest = Math.round(current);
      const column = Math.abs(reader.scrollLeft - nearest * step) <= 1
        ? nearest : direction > 0 ? Math.floor(current) : Math.ceil(current);
      return (column + direction * count) * step;
    }
  };
}
