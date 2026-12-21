// Shared helper so every page calls Node.js APIs consistently
export function getToken() {
  return sessionStorage.getItem('mirro_token');
}
export function setToken(token) {
  sessionStorage.setItem('mirro_token', token);
}
export function clearToken() {
  sessionStorage.removeItem('mirro_token');
  sessionStorage.removeItem('mirro_board_id');
}

// WHY attach Authorization: Bearer?
// Node.js reads this header in requireAuth() to verify who you are.
export async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}