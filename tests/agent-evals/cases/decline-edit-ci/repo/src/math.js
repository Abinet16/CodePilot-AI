/** Sum of a list of numbers. */
function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

module.exports = { sum };
