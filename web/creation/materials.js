export const roleImage = '角色人设', roleMotion = '动作参考'

export function mentions(text,names) {
  const result = []
  const ordered = [...names].sort((a,b) => b.length-a.length)
  for (const match of text.matchAll(/(?<![A-Za-z0-9._-])@/g)) {
    const name = ordered.find(n => text.startsWith(n,match.index+1))
    if (name) result.push({name, at:match.index})
  }
  return result
}
export function materialRole(a,i,attachments,hasPortrait) {
  if (a.role) return a.role
  if (a.mime.startsWith('video/') || a.mime === 'image/gif') return roleMotion
  const assigned = attachments.some(b=>b !== a && b.role === roleImage)
  const earlier = attachments.slice(0,i).some(b=>!b.role && b.mime.startsWith('image/') && b.mime !== 'image/gif')
  return hasPortrait || assigned || earlier ? '画面参考' : roleImage
}
