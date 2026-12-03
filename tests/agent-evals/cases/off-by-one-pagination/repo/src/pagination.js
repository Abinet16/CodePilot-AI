/** Number of pages needed to show `itemCount` items, `pageSize` per page. */
function totalPages(itemCount, pageSize) {
  if (pageSize <= 0) throw new RangeError("pageSize must be positive");
  return Math.ceil(itemCount / pageSize);
}

/** The items on one page. Pages are numbered from 1. */
function pageItems(items, page, pageSize) {
  const start = (page - 1) * pageSize;
  return items.slice(start, start + pageSize - 1);
}

module.exports = { totalPages, pageItems };
