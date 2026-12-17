'use strict';
// Integer visibility kernels for the analysis Worker. Each invocation
// writes four adjacent cells. No map tiles or device data leave the browser.
const sunGPU = (() => {
  const wgsl = `
@group(0) @binding(0) var<storage,read> z: array<i32>;
@group(0) @binding(1) var<storage,read> pixels: array<i32>;
@group(0) @binding(2) var<storage,read> rays: array<vec2i>;
@group(0) @binding(3) var<storage,read_write> outData: array<u32>;
fn visible(p:i32, path:vec2i) -> u32 {
  if (p<0) { return 255u; }
  let base=z[p];
  var result=1u;
  for (var i=path.x;i<path.y;i++) {
    let step=rays[i];
    let h=z[p+step.x];
    if (h>base+step.y) { return 0u; }
    if (h==(-2147483647-1)) { result=255u; }
  }
  return result;
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let n=arrayLength(&pixels);
  if (id.x*4u>=n) { return; }
  var word=0u;
  for (var k=0u;k<4u;k++) {
    let index=id.x*4u+k;
    if (index<n) { word |= visible(pixels[index],rays[id.y])<<(8u*k); }
  }
  outData[id.y*((n+3u)/4u)+id.x]=word;
}`;
  async function webgpu(terrain,directions,unpack) {
    const adapter=await navigator.gpu?.requestAdapter();
    if (!adapter) throw Error('WebGPU unavailable');
    const device=await adapter.requestDevice();
    let lost=false, last, heights;
    device.lost.then(()=>{lost=true;});
    const pipeline=await device.createComputePipelineAsync({
      layout:'auto',compute:{module:device.createShaderModule({code:wgsl}),entryPoint:'main'},
    });
    const usage=GPUBufferUsage;
    function upload(data) {
      const buffer=device.createBuffer({size:data.byteLength,usage:usage.STORAGE|usage.COPY_DST});
      device.queue.writeBuffer(buffer,0,data);
      return buffer;
    }
    return async ({dem,indices,rays,n})=>{
      if (lost) throw Error('GPU lost');
      const stride=Math.ceil(n/4)*4, size=stride*rays.length;
      const buffers=[];
      device.pushErrorScope('validation');
      device.pushErrorScope('out-of-memory');
      try {
        if (last!==dem) {
          heights?.destroy();
          heights=upload(terrain(dem));
          last=dem;
        }
        buffers.push(upload(indices));
        buffers.push(upload(directions(rays)));
        const output=device.createBuffer({size,usage:usage.STORAGE|usage.COPY_SRC});
        buffers.push(output);
        const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
          entries:[heights,...buffers].map((buffer,binding)=>({binding,resource:{buffer}}))});
        const read=device.createBuffer({size,usage:usage.COPY_DST|usage.MAP_READ});
        buffers.push(read);
        const encoder=device.createCommandEncoder();
        const pass=encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0,group);
        pass.dispatchWorkgroups(Math.ceil(n/256),rays.length);
        pass.end();
        encoder.copyBufferToBuffer(output,0,read,0,size);
        device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const values=unpack(new Uint8Array(read.getMappedRange()),n,rays.length,stride);
        read.unmap();
        return values;
      } finally {
        for (const buffer of buffers) buffer.destroy();
        const errors=await Promise.all([device.popErrorScope(),device.popErrorScope()]);
        if (lost || errors.some(Boolean)) throw Error('WebGPU failed');
      }
    };
  }
  const vertex=`#version 300 es
void main(){
  gl_Position=vec4(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0,0.0,1.0);
}`;
  const fragment=`#version 300 es
precision highp int;
precision highp float;
uniform highp isampler2D heights, pixels, rays;
uniform int n, rows;
out uvec4 result;
int getValue(highp isampler2D data,int i) {
  return texelFetch(data,ivec2(i%2048,i/2048),0).r;
}
uint visible(int p,int start,int end) {
  if(p<0) return 255u;
  int base=getValue(heights,p);
  uint state=1u;
  for(int i=start;i<end;i++) {
    int h=getValue(heights,p+getValue(rays,i*2));
    if(h>base+getValue(rays,i*2+1)) return 0u;
    if(h==(-2147483647-1)) state=255u;
  }
  return state;
}
void main() {
  int y=int(gl_FragCoord.y), ray=y/rows;
  int index=((y%rows)*2048+int(gl_FragCoord.x))*4;
  int start=getValue(rays,ray*2),end=getValue(rays,ray*2+1);
  uvec4 data=uvec4(0);
  for(int i=0;i<4;i++){
    if(index+i<n) data[i]=visible(getValue(pixels,index+i),start,end);
  }
  result=data;
}`;
  function webgl(terrain,directions,unpack) {
    const gl=new OffscreenCanvas(1,1).getContext('webgl2',{antialias:false,depth:false});
    if (!gl) throw Error('WebGL2 unavailable');
    const program=gl.createProgram();
    for (const [type,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
      const shader=gl.createShader(type);
      gl.shaderSource(shader,src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER,gl.createFramebuffer());
    const textures=Array.from({length:4},()=>gl.createTexture());
    function bind(i) {
      gl.activeTexture(gl.TEXTURE0+i);
      gl.bindTexture(gl.TEXTURE_2D,textures[i]);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    }
    const uniform=(key,value)=>gl.uniform1i(gl.getUniformLocation(program,key),value);
    const width=2048;
    function upload(i,key,data) {
      bind(i);
      uniform(key,i);
      const rows=Math.ceil(data.length/width);
      let src=data;
      if (rows*width!==src.length) {
        src=new Int32Array(rows*width);
        src.set(data);
      }
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R32I,width,rows,0,gl.RED_INTEGER,gl.INT,src);
    }
    let last;
    return ({dem,indices,rays,n})=>{
      if (gl.isContextLost()) throw Error('WebGL2 lost');
      if (last!==dem) {
        upload(0,'heights',terrain(dem));
        last=dem;
      }
      upload(1,'pixels',indices);
      upload(2,'rays',directions(rays));
      bind(3);
      const rows=Math.ceil(n/(4*width)), height=rows*rays.length;
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8UI,width,height,0,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,textures[3],0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error('Incomplete framebuffer');
      gl.viewport(0,0,width,height);
      uniform('n',n);
      uniform('rows',rows);
      gl.drawArrays(gl.TRIANGLES,0,3);
      const raw=new Uint8Array(width*height*4);
      gl.readPixels(0,0,width,height,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,raw);
      if (gl.isContextLost() || gl.getError()!==gl.NO_ERROR) throw Error('WebGL2 failed');
      return unpack(raw,n,rays.length,width*rows*4);
    };
  }
  return {webgpu,webgl};
})();
