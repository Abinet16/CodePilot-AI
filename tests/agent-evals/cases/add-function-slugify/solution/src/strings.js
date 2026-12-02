/** Upper-cases the first letter of a string. */
function capitalize(text) {
  if (text.length === 0) return text;
  return text[0].toUpperCase() + text.slice(1);
}

/** Turns a title into a URL slug: lowercase a-z and 0-9 words joined by single hyphens. */
function slugify(title) {
  return title
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9]/g, ""))
    .filter((word) => word.length > 0)
    .join("-");
}

module.exports = { capitalize, slugify };
