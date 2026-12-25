import * as THREE from 'three';
import shell from './speedModule.json';
import {stockMast} from './stockGripper';

const cache=new WeakMap<THREE.Object3D,THREE.Object3D>();
// The stock and six-axis quick releases are separate joints. Keep their physical
// firing origins and place only the two connected pieces of the balance SM01 on them.
export function heavySpeedModule(source:THREE.Object3D,url:string) {
  const stock=stockMast(url);
  if(!stock&&url!=='/assets/robot-heavy-concept.glb')return source;
  const cached=cache.get(source);if(cached)return cached;
  const scene=source.clone(true);
  const parent=scene.getObjectByName(stock?'GunPitch':'HCLauncher');
  if(!parent)return source;
  const end=stock ? .300 : .304;
  const module=parent.getObjectByName('MuzzleSpeedModule');
  if(stock&&module)module.removeFromParent();
  const start=stock ? .130 : .146;
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(shell.points,3));
  geometry.setIndex(shell.indices);
  geometry.computeBoundingBox();
  const bounds=geometry.boundingBox!;
  const longitudinal=(end-start)/(bounds.max.x-bounds.min.x);
  const radial=42.5/17/1e6;
  geometry.translate(-bounds.min.x,0,0);
  geometry.scale(longitudinal,radial,radial);
  geometry.translate(start,0,0);
  const surface=geometry.toNonIndexed();
  surface.computeVertexNormals();
  const metal=new THREE.MeshStandardMaterial({color:0x606269,roughness:.45,metalness:.55,side:THREE.DoubleSide});
  const body=new THREE.Mesh(surface,metal);
  body.name='MuzzleSpeedModule';
  parent.add(body);
  const lamp=new THREE.MeshStandardMaterial({color:0xffffff,emissive:0xffffff,toneMapped:false});
  lamp.name='TeamGlow';
  // The 305 shell is 43.4 mm across the flats. Use the width of the original
  // GunPitch_TeamGlow strip, one strip on each side of the enlarged housing.
  const strips=new THREE.BoxGeometry(end-start-.046,.008,.004);
  for(const side of [-1,1]){
    const bar=new THREE.Mesh(strips,lamp);
    bar.position.set((end+start)/2,0,side*21.7*42.5/17/1000);
    parent.add(bar);
  }
  cache.set(source,scene);
  return scene;
}
