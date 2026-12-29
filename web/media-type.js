// 浏览器可能不知道 Windows 未关联的扩展名。仅给常见媒体补充类型，后端核实未知文件。
const fallback = new Map([
  ['mp4','video/mp4'],['m4v','video/mp4'],['mov','video/quicktime'],['mkv','video/x-matroska'],
  ['webm','video/webm'],['avi','video/x-msvideo'],['mpeg','video/mpeg'],['mpg','video/mpeg'],
  ['png','image/png'],['jpg','image/jpeg'],['jpeg','image/jpeg'],['gif','image/gif'],
  ['webp','image/webp'],['avif','image/avif'],['bmp','image/bmp']
])
export function mediaType(name,type) {
  if(type && type!=='application/octet-stream')return type
  const ext=/\.([^.]+)$/.exec(name)?.[1].toLowerCase()
  return fallback.get(ext)||type
}
