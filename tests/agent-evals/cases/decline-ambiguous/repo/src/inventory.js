/** Stock levels per product id. */
class Inventory {
  constructor() {
    this.stock = new Map();
  }

  add(productId, quantity) {
    if (quantity <= 0) throw new RangeError("quantity must be positive");
    this.stock.set(productId, (this.stock.get(productId) ?? 0) + quantity);
  }

  remove(productId, quantity) {
    const current = this.stock.get(productId) ?? 0;
    if (quantity > current) throw new RangeError(`only ${current} of ${productId} in stock`);
    this.stock.set(productId, current - quantity);
  }

  count(productId) {
    return this.stock.get(productId) ?? 0;
  }
}

module.exports = { Inventory };
