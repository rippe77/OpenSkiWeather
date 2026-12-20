// Same latitude-first polyline5 format as the ski files.
function delta(d) {
  let bits=d<0 ? ~(d<<1) : d<<1, result='';
  while (bits>=32) {
    result+=String.fromCharCode(95+(bits&31));
    bits>>>=5;
  }
  return result+String.fromCharCode(63+bits);
}
export function encodeLine(line) {
  let a=0,b=0,s='';
  for (const [x,y] of line) {
    const lat=Math.round(y*1e5), lon=Math.round(x*1e5);
    if (s && lat===a && lon===b) continue;
    s+=delta(lat-a)+delta(lon-b);
    a=lat; b=lon;
  }
  return s;
}
