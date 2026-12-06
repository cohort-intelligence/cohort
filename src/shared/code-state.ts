import type { CodeState } from './contracts'

export function sameCodeState(left: CodeState, right: CodeState): boolean {
  return left.id === right.id && left.head === right.head
}
