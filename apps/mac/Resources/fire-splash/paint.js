// Both inputs are sRGB images with transparency. The base is the print's black and white; the ink image is white, and
// its alpha is how much of each pixel the spot ink covers. Their two alphas add up to the print's own, so where the
// print has nothing the canvas stays clear and the page's background shows.
// The caller owns loading, sizing, caption layout and the lifecycle of the returned canvas.
function paintFirePrint(base, mask, accent, width=base.naturalWidth) {
  const height=Math.round(width*base.naturalHeight/base.naturalWidth)
  const out=document.createElement('canvas')
  out.width=width
  out.height=height
  const g=out.getContext('2d',{colorSpace:'srgb'})
  g.imageSmoothingQuality='high'
  g.drawImage(mask,0,0,width,height)
  g.globalCompositeOperation='source-in'
  g.fillStyle=accent
  g.fillRect(0,0,width,height)
  g.globalCompositeOperation='lighter'
  g.drawImage(base,0,0,width,height)
  g.globalCompositeOperation='source-over'
  return out
}
