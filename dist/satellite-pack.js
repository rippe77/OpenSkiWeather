'use strict';
// Separate from the projection worker: an encoder may tie up its thread for
// tens of milliseconds. Only true-colour pixels reach this optional worker.
onmessage = async ({data:{rgb,tile}})=>{
  try {
    const canvas=new OffscreenCanvas(tile,tile);
    const ctx=canvas.getContext('2d');
    const image=ctx.createImageData(tile,tile), rgba=image.data;
    for (let i=0,k=0;i<rgb.length;i+=3,k+=4) {
      rgba[k]=rgb[i];
      rgba[k+1]=rgb[i+1];
      rgba[k+2]=rgb[i+2];
      // Sentinel TCI black is no data. WebP stores alpha losslessly.
      rgba[k+3]=(rgb[i] || rgb[i+1] || rgb[i+2]) ? 255 : 0;
    }
    ctx.putImageData(image,0,0);
    const blob=await canvas.convertToBlob({type:'image/webp',quality:0.92});
    postMessage(blob.type==='image/webp' ? blob : null);
  } catch { postMessage(null); }
};
