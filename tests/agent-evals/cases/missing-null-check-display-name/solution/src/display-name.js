/** The name shown next to a comment. */
function displayName(user) {
  if (!user) return "Anonymous";
  if (!user.profile) return user.username || "Anonymous";
  const first = user.profile.firstName.trim();
  const last = user.profile.lastName.trim();
  return `${first} ${last}`.trim();
}

module.exports = { displayName };
