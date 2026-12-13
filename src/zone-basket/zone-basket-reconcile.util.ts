export function symbolsMatch(left: string, right: string): boolean {
  const norm = (value: string) => value.trim().toUpperCase().replace(/M$/i, '');
  return norm(left) === norm(right);
}
