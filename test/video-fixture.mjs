import { execFileSync } from 'node:child_process'

// 固定 720×720、24 帧、4 秒，含静音音轨，开发树和发布树均不读取个人作品。
export function sampleVideo(file,ffmpeg='ffmpeg') {
  execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=720x720:rate=24',
    '-f','lavfi','-i','anullsrc','-t','4','-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
}
