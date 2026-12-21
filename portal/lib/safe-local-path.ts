// Pure module (tests load it directly).
/** `raw` if it is a path on this site ("/x", not "//host" or "/\\host"), else "/login". */
export function safeLocalPath(raw: string | null | undefined) {
  const value = raw ?? "";
  return /^\/(?![\/\\])/.test(value) && !/[\r\n]/.test(value) ? value : "/login";
}
