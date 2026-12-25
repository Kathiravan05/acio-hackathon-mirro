/**
 * Small human-readable text and title formatting helpers.
 */

/**
 * Generates a readable default board title containing the creation date and time.
 *
 * @param {Date} [date=new Date()] - Timestamp used to format the title.
 * @returns {string} Example: "Untitled - Dec 22, 2026 06:39 AM".
 */
export function formatUntitledBoardName(date = new Date()) {
  const d = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const t = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `Untitled - ${d} ${t}`;
}

/**
 * Collapses consecutive whitespace/newlines and truncates long strings for activity logs.
 *
 * @param {unknown} text - Source text.
 * @param {number} [maxLen=40] - Maximum characters retained before adding an ellipsis.
 * @returns {string} Normalized snippet string.
 */
export function shortSnippet(text, maxLen = 40) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}
