export class VideoError extends Error {}

// 本地输入、回执或核验出了问题，重新连接不能修复。
export function local(message, fn) {
  try { return fn() }
  catch (cause) {
    if (cause instanceof VideoError) throw cause
    throw new VideoError(message, { cause })
  }
}
