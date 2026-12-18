'use strict';
// Direct regional services. Coverage cells are a coarse request filter only.
// Individual tiles and samples can still be missing inside a survey.
const terrainSurveys = (() => {
  function covered(index, level, lat, lng) {
    const [x,y] = world({lat,lng}).map(t => Math.floor(t * 2**level));
    const edges = index[y];
    if (!edges) return false;
    for (let i=0; i<edges.length; i+=2) {
      if (x < edges[i]) break;
      if (x < edges[i+1]) return true;
    }
    return false;
  }
  function candidates(lat,lng,zoom) {
    if (zoom >= 17 && lng < -52 && lng > -142 && covered(surveyCoverage.hrdem,11,lat,lng))
      return [['hrdem',17]];
    if (zoom >= 15 && lat >= 45.55 && lat <= 46.75 && lng >= 10.55 && lng <= 13.25 &&
        covered(surveyCoverage.veneto,13,lat,lng)) {
      const cortina = lat >= 46.46 && lat <= 46.68 && lng >= 11.98 && lng <= 12.26;
      return cortina && zoom >= 16 ? [['veneto2',16],['veneto5',15]] : [['veneto5',15]];
    }
    return [];
  }

  // NRCan's Web Mercator export repeats the nearest sample, introducing
  // artificial steps in slope. Read the 1 m Canada Atlas Lambert grid instead.
  // EPSG:3979, GRS 80, Lambert conformal conic with standard parallels 49°, 77°.
  const rad = Math.PI/180, e = Math.sqrt(2/298.257222101 - 1/298.257222101**2);
  const wgs84E2 = 2/298.257223563 - 1/298.257223563**2;
  const m = p => Math.cos(p)/Math.sqrt(1-(e*Math.sin(p))**2);
  const t = p => Math.tan(Math.PI/4-p/2)*((1+e*Math.sin(p))/(1-e*Math.sin(p)))**(e/2);
  const p1 = 49*rad, p2 = 77*rad;
  const n = Math.log(m(p1)/m(p2))/Math.log(t(p1)/t(p2));
  const rho0 = 6378137*m(p1)/n;
  function lambert(lat,lng) {
    // Inverse EPSG:1946 coordinate-frame transform, WGS 84 to NAD83(CSRS).
    // Treating the two datums as identical moves a ridge by about one cell.
    const phi = lat*rad, lambda = lng*rad;
    const sin = Math.sin(phi), cos = Math.cos(phi);
    const radius = 6378137/Math.sqrt(1-wgs84E2*sin*sin);
    const x = radius*cos*Math.cos(lambda)+0.991, y = radius*cos*Math.sin(lambda)-1.9072;
    const z = radius*(1-wgs84E2)*sin-0.5129;
    const rx = -1.25033e-7, ry = -4.6785e-8, rz = -5.6529e-8;
    const X = x+ry*z-rz*y, Y = y+rz*x-rx*z, Z = z+rx*y-ry*x;
    const p = Math.atan2(Z+radius*e*e*sin,Math.hypot(X,Y));
    const rho = rho0*(t(p)/t(p1))**n, theta = n*(Math.atan2(Y,X)+95*rad);
    return [rho*Math.sin(theta), rho0-rho*Math.cos(theta)];
  }
  function canada(x,y) {
    const project = (i,j) => lambert(...coords(i/2**17,j/2**17));
    const corners = [project(x,y), project(x+1,y), project(x,y+1), project(x+1,y+1)];
    const east = corners.map(p=>p[0]), north = corners.map(p=>p[1]);
    // WCS 1.1 uses the centres of the first and last cells. Include the
    // neighbours needed for bilinear sampling along all four tile edges.
    const left = Math.floor(Math.min(...east)) - 0.5, top = Math.ceil(Math.max(...north)) + 0.5;
    const right = Math.ceil(Math.max(...east)) + 0.5, bottom = Math.floor(Math.min(...north)) - 0.5;
    const width = right-left+1, height = top-bottom+1;
    const crs = 'urn:ogc:def:crs:EPSG::3979';
    const url = 'https://datacube.services.geo.ca/wrapper/ogc/elevation-hrdem-mosaic?' + new URLSearchParams({
      service:'WCS', version:'1.1.1', request:'GetCoverage', identifier:'dtm', format:'image/geotiff',
      boundingbox:[left,bottom,right,top,crs].join(','), GridBaseCRS:crs, GridOffsets:'1,-1',
    });
    function validate(image) {
      const [x0,y0] = image.getOrigin(), [dx,dy] = image.getResolution();
      if (image.getWidth() !== width || image.getHeight() !== height ||
          image.getSampleFormat() !== 3 || image.getBitsPerSample() !== 32 ||
          image.getGeoKeys().ProjectedCSTypeGeoKey !== 3979 ||
          x0 !== left-0.5 || y0 !== top+0.5 || dx !== 1 || dy !== -1)
        throw Error('Unexpected HRDEM grid');
    }
    // A zoom 17 tile spans at most 306 projected metres. Interpolate the
    // projected corners to avoid doing an ellipsoidal projection per pixel.
    function sample(values) {
      const out = new Float32Array(256*256);
      for (let j=0; j<256; j++) {
        const v = (j+0.5)/256;
        const x0 = east[0]*(1-v)+east[2]*v-left, x1 = east[1]*(1-v)+east[3]*v-left;
        const y0 = top-north[0]*(1-v)-north[2]*v, y1 = top-north[1]*(1-v)-north[3]*v;
        for (let i=0; i<256; i++) {
          const u = (i+0.5)/256;
          const px = x0*(1-u)+x1*u, py = y0*(1-u)+y1*u;
          const col = Math.floor(px), row = Math.floor(py);
          const k = row*width+col, a = px-col, b = py-row;
          out[256*j+i] = (values[k]*(1-a)+values[k+1]*a)*(1-b) +
            (values[k+width]*(1-a)+values[k+width+1]*a)*b;
        }
      }
      return out;
    }
    return {url, validate, sample};
  }

  // Veneto publishes numerical DTM bands via WMS. Request an explicit
  // reversible colour ramp, never infer heights from the default map style.
  // Red identifies a 45 m interval. Green and blue trace a square edge in
  // each interval so the code stays continuous even at the turning points.
  const ramp = '<ColorMapEntry color="#000000" quantity="-1" opacity="0"/>' +
    Array.from({length:81}, (_,i) => {
      const red = (i*3+2).toString(16).padStart(2,'0');
      const gb = ['0000','ff00','ffff','00ff'][i%4];
      return '<ColorMapEntry color="#'+red+gb+'" quantity="'+i*45+'"/>';
    }).join('');
  function veneto(name,bbox) {
    const layers = name === 'veneto2' ? 'rv:DTM_2m_clip' : 'rv:DTM_RV_5m_3003';
    const style = '<StyledLayerDescriptor version="1.0.0" xmlns="http://www.opengis.net/sld">' +
      '<NamedLayer><Name>'+layers+'</Name><UserStyle><FeatureTypeStyle><Rule><RasterSymbolizer>' +
      '<ColorMap type="ramp" extended="true">'+ramp+'</ColorMap></RasterSymbolizer>' +
      '</Rule></FeatureTypeStyle></UserStyle></NamedLayer></StyledLayerDescriptor>';
    return 'https://idt2-geoserver.regione.veneto.it/geoserver/ows?' + new URLSearchParams({
      service:'WMS', version:'1.3.0', request:'GetMap', layers, format:'image/png', crs:'EPSG:3857',
      bbox, width:768, height:768, styles:'', transparent:'true', sld_body:style,
    });
  }
  function metres(r,g,b) {
    // At a corner red may round into the next interval. The fixed channel
    // and red must both agree, otherwise the server changed the encoding.
    const index = Math.floor((r-2)/3);
    for (let i=index; i>=index-1; i--) {
      if (i<0 || i>=80) continue;
      const side = i%4;
      if ((side===0 && b!==0) || (side===1 && g!==255) ||
          (side===2 && b!==255) || (side===3 && g!==0)) continue;
      const part = (side===0 ? g : side===1 ? b : side===2 ? 255-g : 255-b)/255;
      if (Math.abs(r-2-3*(i+part)) <= 1.01) return 45*(i+part);
    }
    throw Error('Unexpected Veneto elevation encoding');
  }
  function venetoHeights(rgba) {
    // Average nine subpixels to reduce stair steps from WMS reprojection.
    // A gap in the footprint remains a gap for the next provider to fill.
    const out = new Float32Array(256*256);
    for (let j=0; j<256; j++) for (let i=0; i<256; i++) {
      let sum = 0;
      for (let y=0; y<3; y++) for (let x=0; x<3; x++) {
        const k = ((3*j+y)*768+3*i+x)*4;
        sum += rgba[k+3]===255 ? metres(rgba[k],rgba[k+1],rgba[k+2]) : NaN;
      }
      out[256*j+i] = sum/9;
    }
    return out;
  }
  return {candidates, canada, veneto, venetoHeights};
})();
