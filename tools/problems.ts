export interface Problem {
  level: 'error' | 'warning';
  /** Stable: a script or an agent can match on it. */
  code: string;
  file?: string;
  line?: number;
  /** The manifest field, such as `blocks.0.type`. */
  field?: string;
  message: string;
  fix: string;
}

export function formatProblem(p: Problem): string {
  const where = [p.file && (p.line ? `${p.file}:${p.line}` : p.file), p.field && `field ${p.field}`]
    .filter(Boolean)
    .join(', ');
  return `${p.level} [${p.code}]${where ? ` ${where}` : ''}\n  ${p.message}\n  Fix: ${p.fix}`;
}
