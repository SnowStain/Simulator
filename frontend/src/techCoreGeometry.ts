import * as THREE from 'three';

// RMUC 2027 V1.0.0, figures 4-39 and 5-6 to 5-9. All drawing coordinates
// are in mm. Looking into the pin, the drawing's (right, up) is (-Z, +Y).
type Point = [number, number];
const pi = Math.PI;
const enamel = 0x404040, face = 0x464749, rim = 0x252931, rubber = 0x14181f;
const steel = 0x838b92, edge = 0x5c656f, silver = 0xbfc5c9;
const white = 0xffffff;
const vector = (x:number,y:number,z:number) => new THREE.Vector3(x,y,z);

// Bake once per independently moving part. In particular, all 37 angle
// indicators form one draw with individually addressable vertex colours.
class Part {
  positions:number[] = [];
  normals:number[] = [];
  colors:number[] = [];

  add(g:THREE.BufferGeometry, color:number) {
    const p = g.getAttribute('position'), n = g.getAttribute('normal');
    const c = new THREE.Color(color);
    for (let i=0; i<(g.index?.count ?? p.count); i++) {
      const k = g.index ? g.index.getX(i) : i;
      this.positions.push(p.getX(k)*.001,p.getY(k)*.001,p.getZ(k)*.001);
      this.normals.push(n.getX(k),n.getY(k),n.getZ(k));
      this.colors.push(c.r,c.g,c.b);
    }
    g.dispose();
  }
  box(color:number,x:number,y:number,z:number,dx:number,dy:number,dz:number,roll=0) {
    this.add(new THREE.BoxGeometry(dx,dy,dz).rotateX(roll).translate(x,y,z),color);
  }
  tube(color:number,r:number,a:THREE.Vector3,b:THREE.Vector3,sides=16) {
    const dir = b.clone().sub(a), mid = a.clone().lerp(b,.5);
    const g = new THREE.CylinderGeometry(r,r,dir.length(),sides);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(vector(0,1,0),dir.normalize()));
    this.add(g.translate(mid.x,mid.y,mid.z),color);
  }
  axial(color:number,r:number,x0:number,x1:number,u=0,v=0,sides=24) {
    this.tube(color,r,vector(x0,v,-u),vector(x1,v,-u),sides);
  }
  lathe(color:number,profile:Point[]) {
    this.add(new THREE.LatheGeometry(profile.map(([r,x])=>new THREE.Vector2(r,x)),32).rotateZ(-pi/2),color);
  }
  plate(color:number,x:number,depth:number,outline:Point[],cutout?:Point[]) {
    const path = (coords:Point[])=>coords.map(([u,v])=>new THREE.Vector2(u,v));
    const shape = new THREE.Shape(path(outline));
    if (cutout) shape.holes.push(new THREE.Path(path(cutout)));
    const g = new THREE.ExtrudeGeometry(shape,{depth,bevelEnabled:false});
    this.add(g.rotateY(pi/2).translate(x,0,0),color);
  }
  // Sloping faces between two polygonal sections. Vertices are wound
  // clockwise looking into the socket, as in the front elevation.
  bevel(color:number,front:number,back:number,outline:Point[],scale:number) {
    const vertices:number[]=[];
    for(let i=0;i<outline.length;i++){
      const [u,v]=outline[i],[s,t]=outline[(i+1)%outline.length];
      if(back<front)vertices.push(front,v,-u,front,t,-s,back,t*scale,-s*scale,
        front,v,-u,back,t*scale,-s*scale,back,v*scale,-u*scale);
      else vertices.push(front,v,-u,back,t*scale,-s*scale,front,t,-s,
        front,v,-u,back,v*scale,-u*scale,back,t*scale,-s*scale);
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
    g.computeVertexNormals();
    this.add(g,color);
  }
  bolt(x:number,u:number,v:number,r=3.5) {
    this.axial(rubber,r+1,x,x+1,u,v,10);
    this.axial(steel,r,x+1,x+2,u,v,10);
    this.axial(rim,r*.55,x+2,x+2.5,u,v,6);
  }
  attach(parent:THREE.Group,name:string,material:THREE.Material) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(this.positions,3));
    g.setAttribute('normal',new THREE.Float32BufferAttribute(this.normals,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(this.colors,3));
    const mesh = new THREE.Mesh(g,material);
    mesh.name = name;
    parent.add(mesh);
    return mesh;
  }
}

function housing(head:THREE.Group,metal:THREE.Material,glass:THREE.Material) {
  const body = new Part(), sides = new Part(), dial = new Part();
  const w = 259*Math.cos(pi/6), half = 307/2, tip = half+259/2;
  const hex:Point[] = [[0,tip],[w,half],[w,-half],[0,-tip],[-w,-half],[-w,half]];
  const slot:Point[] = [[-47,-242],[-47,54],[0,81],[47,54],[47,-242],[0,-269]];
  const inner:Point[] = [[-84,132],[0,181],[84,132],[84,58],[132,30],[132,-125],[84,-153],[84,-230],[0,-279],[-84,-230],[-84,-153],[-132,-125],[-132,30],[-84,58]];
  // Rear shell, stepped perimeter, inset guide channel and its two rails.
  // STEP 1751924, panels 1645809/1646884. Their 2 mm skins taper
  // from a 106 mm central flat to a 304 mm long outside edge. The
  // measured depth change is 43 mm across each side of the rear cover.
  const rear:Point[]=[[-53,199.65],[53,199.65],[225.45,151.1],[225.45,-151.1],
    [53,-199.65],[-53,-199.65],[-225.45,-151.1],[-225.45,151.1]];
  body.plate(rim,-79,39,hex.map(([u,v])=>[u*.81,v*.81]));
  body.bevel(enamel,-40,-79,hex,.81);
  body.plate(enamel,-40,39,hex);
  body.plate(rubber,-1,3,hex);
  body.plate(face,2,33,hex,inner);
  body.plate(enamel,2,36,inner,slot);
  body.plate(rubber,2,1,slot);
  body.bevel(edge,35,36.5,hex,.985);
  // Separate back cover, circular motor flange and its captive fasteners.
  const rearSkin=new Part();
  rearSkin.plate(enamel,-91,2,rear);
  for(const s of [-1,1]) {
    rearSkin.plate(rim,-92,1,[[68*s,79],[89*s,66],[89*s,-66],[68*s,-79]]);
    for(const h of [-134,134])rearSkin.axial(steel,3,-94,-91,173*s,h,6);
    for(let k=-6;k<=6;k++)rearSkin.box(rubber,-92,k*12,s*128,3,6,29);
  }
  for(let i=0;i<rearSkin.positions.length;i+=3){
    const depth=Math.max(0,Math.abs(rearSkin.positions[i+2])-.053)*(.043/.17245);
    rearSkin.positions[i]+=depth;
  }
  const skin=new THREE.BufferGeometry();
  skin.setAttribute('position',new THREE.Float32BufferAttribute(rearSkin.positions,3));
  skin.computeVertexNormals();
  body.positions.push(...rearSkin.positions);
  body.colors.push(...rearSkin.colors);
  body.normals.push(...skin.getAttribute('normal').array);
  skin.dispose();
  body.axial(rim,98,-91,-85);
  body.axial(edge,84,-94,-91);
  for(let k=0;k<8;k++){
    const a=k*pi/4;
    body.axial(steel,4,-97,-94,78*Math.cos(a),78*Math.sin(a),6);
  }
  body.axial(rim,71,-115,-78,0,0);
  body.axial(edge,59,-121,-113);
  body.axial(rubber,46,-136,-119);
  body.axial(rim,32,4,27,0,15);
  body.axial(steel,28,27,31,0,15);
  body.axial(rubber,24,31,32,0,15);
  body.tube(edge,4,vector(9,-230,0),vector(9,-20,0),12);
  for (const sign of [-1,1]) {
    const mirror = (pts:Point[]):Point[] => pts.map(([u,v])=>[sign*u,v]);
    body.plate(rim,35,7,mirror([[84,58],[132,30],[132,-125],[84,-153]]));
    sides.plate(white,42,1,mirror([[85,38],[114,21],[114,-116],[85,-133]]));
    body.box(rim,11,-95,sign*39,16,291,14);
    body.tube(silver,4,vector(21,-237,sign*39),vector(21,46,sign*39),10);
    for (const v of [-230,43]){
      body.box(edge,17,v,sign*39,29,16,15);
      body.bolt(31.5,sign*39,v,2.5);
    }
    // Fixed bearing blocks and thin guide lips remain on the head as P tips up.
    body.box(rubber,37,-102,sign*46,5,277,3);
    body.box(edge,38,-102,sign*48,2,277,1.8);
    for (const v of [-214,-164,-114,-64,-14,36]) {
      body.bolt(38,sign*53,v,2.9);
    }
    for (const [u,v] of [[207,-137],[147,12],[139,76],[16,178],[211,143],[161,-168]]) {
      body.axial(rim,3.5,35,36,u*sign,v,8);
      body.axial(steel,1.8,36,37,u*sign,v,6);
    }
    // Fine seams between the two sloped facets.
    body.plate(rim,35,.65,mirror([[84,132],[w,half],[w,half-1.4],[84,130.6]]));
    body.plate(rim,35,.65,mirror([[84,132],[84.9,132.5],[84.9,58],[84,58]]));
    body.plate(rim,35,.65,mirror([[84,-153],[84.8,-153],[84.8,-234],[84,-234]]));
    for(let j=0;j<5;j++) body.box(rubber,-19,108-13*j,sign*(w+.2),27,5,1);
    for(const y of [-141,-121,123,143]){
      body.tube(steel,3,vector(16,y,sign*w),vector(16,y,sign*(w+1)),8);
    }
  }
  const ends:number[] = [];
  for(let i=-18;i<=18;i++) {
    // Intersect each ray from Q with the sloped or vertical side of the bezel.
    const a = i*pi/36, du = -Math.sin(a), dv = Math.cos(a);
    const radius = Math.min((w-14)/Math.abs(du),(tip-15-15)/(dv+Math.abs(du)*Math.tan(pi/6)));
    const tick = (pad:number):Point[] => {
      const corner=(r:number,offset:number):Point => [du*r+dv*offset,15+dv*r-du*offset];
      return [corner(radius+pad,-5-pad),corner(radius+pad,5+pad),
              corner(radius-46-pad,3.3+pad),corner(radius-46-pad,-3.3-pad)];
    };
    body.plate(rubber,35,1,tick(1.4));
    dial.plate(white,36,1,tick(0));
    ends.push(dial.colors.length/3);
  }
  body.attach(head,'CoreHousing',metal);
  const strip = dial.attach(head,'CoreAngleIndicators',glass);
  const windows = sides.attach(head,'CoreSideLamps',glass);
  return {strip,ends,windows};
}

// Shared by the solid windows and their optical diffusion. Millimetres,
// in the moving pin frame. Keep the intentional gap at the upper right.
export function pinWindows(box:(x:number,y:number,z:number,dx:number,dy:number,dz:number,roll:number)=>void){
  for(let k=0;k<4;k++){
    const a=k*pi/2;
    box(119,17.6*Math.cos(a),17.6*Math.sin(a),66,1.1,8,a);
  }
  const mark=(u:number,v:number,width:number,height:number)=>box(69.4,v,-u,.8,height,width,0);
  for(const [u,v] of [[-1,1],[-1,-1],[1,-1]]) {
    mark(25*u,36*v,30,8);
    mark(36*u,21*v,8,22);
  }
  mark(14,36,8,8); mark(33,36,14,8); mark(36,29,8,6); mark(36,14,8,8);
}

function assemblyPin(q:THREE.Group,p:THREE.Group,slide:THREE.Group,metal:THREE.Material,glass:THREE.Material) {
  const hub = new Part(), hinge = new Part(), mount = new Part(), led = new Part();
  hub.axial(edge,21,30,35);
  hub.axial(enamel,18,35,38);
  hub.axial(rubber,11,38,39);
  hub.axial(steel,7,39,40,0,0,6);
  for(let i=0;i<4;i++)hub.bolt(38,14*Math.sin(i*pi/2),14*Math.cos(i*pi/2),1.55);
  hub.tube(rim,15,vector(0,-15,-36),vector(0,-15,36));
  for (const s of [-1,1]) {
    hub.tube(edge,9,vector(0,-15,36*s),vector(0,-15,40*s),12);
    hub.tube(steel,5,vector(0,-15,40*s),vector(0,-15,41*s),6);
    hub.tube(enamel,10,vector(0,-15,26*s),vector(34,0,13*s));
    hinge.box(enamel,0,-51,23*s,18,103,12);
    hinge.box(steel,8,-53,23*s,4,107,6);
    hinge.tube(edge,11,vector(0,-98,17*s),vector(0,-98,29*s),12);
    mount.box(rim,12,49,23*s,8,100,11);
    mount.box(steel,16,49,23*s,2,94,6);
    mount.box(edge,10,81,23*s,16,22,14);
    mount.bolt(18,23*s,81,2.7);
    mount.box(rim,15,15,32*s,14,49,6);
    mount.box(steel,28,0,35*s,26,49,7);
  }
  hinge.box(rim,2,-94,0,12,14,40);
  hinge.axial(edge,6,8,11,0,-94);
  hinge.axial(rubber,3,11,12,0,-94,6);
  mount.box(enamel,24,49,0,8,94,41);
  mount.box(rim,29,64,0,2,48,14);
  mount.box(edge,30,65,0,1,42,8);
  hub.attach(q,'CoreQBearing',metal);
  hinge.attach(p,'CorePFork',metal);
  mount.box(rim,10,0,0,42,66,69);
  mount.box(enamel,41,0,0,27,79,79);
  const pad:Point[]=[[-50,46],[-46,50],[46,50],[50,46],[50,-46],[46,-50],[-46,-50],[-50,-46]];
  mount.plate(enamel,54,9,pad);
  mount.plate(edge,63,2,pad);
  mount.plate(rim,65,4,pad);
  for(const s of [-1,1])for(const t of [-1,1])mount.bolt(69,s*45,t*45,1.6);
  // Ø36 pin, tip E exactly 169 mm from P, 100 mm proud of the MARK face.
  mount.axial(rubber,18,69,80,0,0,32);
  mount.axial(enamel,18,80,157,0,0,32);
  mount.axial(rubber,18,157,167,0,0,32);
  mount.axial(edge,17,167,169,0,0,32);
  mount.axial(0xba9759,9,168,169.1);
  mount.axial(rubber,6,169.1,169.2);
  mount.axial(silver,3,169.2,169.3);
  for (let k=0;k<4;k++) {
    const a=k*pi/2, y=Math.cos(a), z=Math.sin(a);
    mount.axial(steel,1.5,169,169.3,13*z,13*y,8);
  }
  // 80 mm square MARK. The upper right is deliberately interrupted (fig. 5-8).
  pinWindows((...args)=>led.box(white,...args));
  mount.attach(slide,'CoreAssemblyPin',metal);
  return led.attach(slide,'CoreMark',glass);
}

function energyUnit(unit:THREE.Group,metal:THREE.Material) {
  const part = new Part();
  // True hollow bore Ø40 x 100, bevelled Ø80 / Ø95 end caps. Profile pairs
  // are (radius, distance along the unit) in the section of figure 4-39.
  // STEP 4056214, faces 4031700 and 4020904. The ends are #6b6b6b,
  // with three pairs of keyed flats on the bevels, not a solid tube.
  const cap=0x6b6b6b;
  part.lathe(cap,[[25,0],[35,0],[40,5],[40,25],[37,34],[30,35],[30,25],[20,25],[20,5],[25,0]]);
  part.lathe(0xeee1b9,[[20,25],[30,25],[30,110],[20,110],[20,25]]);
  part.lathe(cap,[[0,100],[20,100],[20,110],[41,110],[47.5,120],[47.5,145],[42.5,150],[0,150]]);
  part.lathe(rim,[[47.5,141],[47.55,141],[47.55,142.5],[47.5,142.5]]);
  part.lathe(enamel,[[40,9],[40.05,9],[40.05,11],[40,11]]);
  for (let i=0;i<3;i++){
    const a=i*2*pi/3;
    part.axial(rim,2.5,99.9,100,12*Math.sin(a),12*Math.cos(a),8);
  }
  for (let i=0;i<6;i++) {
    const a=(i+.5)*pi/3, u=32.5*Math.sin(a), v=32.5*Math.cos(a);
    part.axial(0x333333,3.5,25.5,119.5,u,v,8);
    part.axial(edge,5,24,35,u,v,8);
    part.axial(edge,5,110,120,u,v,8);
  }
  // Six radial faces measured on the shaft (4038650 through 4047884).
  for(const [a,b,c,d] of [[24.525,10.141,27.546,11.377],[21.045,-16.169,23.625,-18.167],[-3.48,-26.309,-3.92,-29.544],
    [-24.525,-10.141,-27.546,-11.377],[-21.045,16.169,-23.625,18.167],[3.48,26.309,3.92,29.544]]) {
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute([
      119.5,b,-a,25.5,b,-a,25.5,d,-c,119.5,b,-a,25.5,d,-c,119.5,d,-c
    ],3));
    g.computeVertexNormals();
    part.add(g,0x333333);
  }
  part.attach(unit,'CoreEnergyUnit',metal);
}

function armParts(foot:THREE.Group,upper:THREE.Group,lower:THREE.Group,metal:THREE.Material) {
  const base = new Part();
  // Both technology-core instances use STEP 1367026, planes 1362811 and
  // 1365457. Section X here is the part's Z relative to the spindle at
  // (-100, -470.8, 84). Its front and rear top corners have 20 mm flats.
  const section=new THREE.Shape([[-455,-511.8],[145,-511.8],[145,10.97],[125,30.97],
    [-435,30.97],[-455,10.97]].map(([x,y])=>new THREE.Vector2(x,y)));
  base.add(new THREE.ExtrudeGeometry(section,{depth:650,bevelEnabled:false}).translate(0,0,-445),enamel);
  base.box(rim,-155,31.2,-120,554,1.2,644);
  // The motor footprint follows the 14-sided relief on 1411428.
  const motor=new THREE.Shape([[-45.5,51.4],[-78.3,24.3],[-120.8,24],[-129.8,31.5],[-133.6,30.1],[-160.4,103.7],
    [-156.6,105.1],[-154.5,116.6],[-121.7,143.7],[-79.2,144],[-70.2,136.5],[-66.4,137.9],[-39.6,64.3],[-43.4,62.9]]
    .map(([x,z])=>new THREE.Vector2(z-84,-x-100)));
  base.add(new THREE.ExtrudeGeometry(motor,{depth:202,bevelEnabled:false}).rotateX(-pi/2),enamel);
  const axis = (color:number,r:number,from:number,to:number)=>base.tube(color,r,vector(0,from,0),vector(0,to,0),24);
  base.box(edge,0,34,0,206,5,206);
  axis(rubber,96,36,48); axis(edge,87,48,54); axis(enamel,75,54,116);
  axis(rim,77,107,115); axis(edge,70,115,121);
  axis(rim,71,154,165); axis(enamel,65,166,202);
  for(let k=0;k<8;k++){
    const x=84*Math.sin(k*pi/4),z=84*Math.cos(k*pi/4);
    base.tube(steel,4,vector(x,48,z),vector(x,56,z),6);
  }
  for (const s of [-1,1]) for(const t of [-1,1])
    base.tube(steel,7,vector(90*s,36,93*t),vector(90*s,43,93*t),6);
  base.attach(foot,'CoreArmBase',metal);
  for (const [link,length,radius] of [[upper,625,43],[lower,580,34]] as const) {
    const rod = new Part();
    const shaft = (color:number,r:number,from:number,to:number)=>rod.tube(color,r,vector(0,from,0),vector(0,to,0),20);
    shaft(enamel,radius,0,length);
    for (const end of [0,length]) {
      const sign=end===0?1:-1;
      shaft(rim,radius+7,end,end+sign*95);
      shaft(edge,radius+6,end+sign*95,end+sign*101);
      shaft(rubber,radius+3,end+sign*101,end+sign*114);
      if (end===0 && link===lower) continue;
      const joint=(color:number,r:number,a:number,b:number)=>rod.tube(color,r,vector(0,end,a),vector(0,end,b),20);
      joint(rim,radius+24,-78,78);
      for (const s of [-1,1]) {
        joint(enamel,radius+17,s*78,s*87);
        joint(edge,radius+6,s*87,s*90);
        joint(rubber,radius+2,s*90,s*92);
        joint(enamel,radius-4,s*92,s*95);
      }
    }
    rod.attach(link,link===upper?'CoreUpperArm':'CoreForearm',metal);
  }
}

export function coreGeometry() {
  const metal = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.55,metalness:.33});
  const glass = new THREE.MeshBasicMaterial({vertexColors:true,toneMapped:false});
  const root = new THREE.Group();
  const group=(parent:THREE.Group,name:string)=>{
    const g=new THREE.Group(); g.name=name; parent.add(g); return g;
  };
  const foot=group(root,'CoreFoot'),upper=group(root,'CoreShoulder'),lower=group(root,'CoreElbow');
  const head=group(root,'CoreHead'),q=group(head,'CoreQ'),p=group(q,'CoreP');
  const slide=group(p,'CoreLift'),unit=group(slide,'CoreUnit');
  q.position.y=.015; p.position.y=-.015;
  const lamps=housing(head,metal,glass);
  const mark=assemblyPin(q,p,slide,metal,glass);
  energyUnit(unit,metal);
  armParts(foot,upper,lower,metal);
  const dispose=()=>{
    root.traverse(o=>{if(o instanceof THREE.Mesh)o.geometry.dispose();});
    metal.dispose(); glass.dispose();
  };
  return {root,foot,upper,lower,head,q,p,slide,unit,lamps,mark,dispose};
}
