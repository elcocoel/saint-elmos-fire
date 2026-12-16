// Both inputs are opaque sRGB images. The ink image is white where the spot ink is solid.
// The caller owns loading, sizing, caption layout and the lifecycle of the returned canvas.
function paintFirePrint(base, mask, accent, width=base.naturalWidth) {
  const height=Math.round(width*base.naturalHeight/base.naturalWidth)
  const out=document.createElement('canvas')
  out.width=width
  out.height=height
  const g=out.getContext('2d',{alpha:false,colorSpace:'srgb'})
  g.imageSmoothingQuality='high'
  g.drawImage(mask,0,0,width,height)
  g.globalCompositeOperation='multiply'
  g.fillStyle=accent
  g.fillRect(0,0,width,height)
  g.globalCompositeOperation='lighter'
  g.drawImage(base,0,0,width,height)
  g.globalCompositeOperation='source-over'
  return out
}
