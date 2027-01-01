import {assembly} from '../rm26/assembly.mjs'
import {Vector3} from 'three'
import {ConvexGeometry} from 'three/examples/jsm/geometries/ConvexGeometry.js'
import {armor,group,box,geo,carbon,steel,black,edge,red,rubber} from './parts.mjs'
import steering from '../rm26/allianceSteering.json' with {type:'json'}
import screw from '../rm26/allianceScrew.json' with {type:'json'}
import deck from '../rm26/allianceDeck.json' with {type:'json'}
import {screwPose} from '../../frontend/src/allianceSuspension.ts'

export function provincialDeck(body){
 const hull=group(body,'ProvincialDeck',0,40.33)
 const hardware=new Set([7,8,9,10,11,12,13,14,15,16,17,33,34,42,43,76,77,82,85,87,88,89,90,91,97,99,114,115,117,118,119,120,123,126,127,130,136])
 const sheet=new Set([27,51,53,63,69,71,75,78,79,81,92,93,95,98,121,129,131,137,138])
 const add=assembly(deck,'hull')
 for(const key of Object.keys(deck)){
  const id=Number(key.slice('hull_'.length))
  add(hull,hardware.has(id)?steel:sheet.has(id)?carbon:black,[id])
 }
 for(const s of [-1,1]){
  armor(body,red,'3',s*264.37,-5.19,0,s*Math.PI/2)
  armor(body,red,'3',0,-5.19,s*264.37,s>0?0:Math.PI)
 }
}

// 6020固定板上方圆件底面由三个三角面组成。截取中心 6 mm 的接触面，
// 沿原棱线插值保留 0.02 mm 的起伏，座底止于固定板上表面。
function steeringSeat(){
 const vertices=[new Vector3(67.49,108.92,-35.3)]
 for(const [x,end] of [[63.97,62.64],[69.97,71.30]]){
  const ratio=(x-end)/(67.49-end)
  const h=108.9+.02*ratio
  vertices.push(new Vector3(x,h,-35.3),new Vector3(x,h,-33-2.3*ratio),
   new Vector3(x,108.9+.02*.55/2.3,-33.55),
   new Vector3(x,107.45,-35.3),new Vector3(x,107.45,-33.55))
 }
 return new ConvexGeometry(vertices).translate(-66.97,-108.175,34.425)
}

// 省赛_丝杆变形_舵轮. Retain both 150 mm arms and the complete 25厚舵轮
// instance, including the orientation stored in the native assembly.
export function provincialCorner(body,i,s,k){
 const a=174.795864/Math.SQRT2
 const pivot=group(body,'Shoulder'+i,a*s,40.33-12.5,a*k)
 pivot.rotation.y=-Math.atan2(k,s)
 const fork=group(pivot,'Fork'+i)
 const top=group(pivot,'Bar'+i+'Top',0,27.5)
 const bottom=group(pivot,'Bar'+i+'Bottom',0,-27.5)
 const nut=group(top,'ScrewNut'+i),rod=group(pivot,'ScrewRod'+i,5,-47.5)
 const nodes={upper:top,lower:bottom,nut,rod,fixed:pivot,fork}
 const bright=new Set([1,2,3,5,12,13,14,16,18,19,20,21,23,24,25,28,29,31,32,48,50,52,54,56,65,70,71,82,83,84,85,86,87,88,89,92,94,96,98,100,101,106,107,108,109,110,111,114,116,117,118,119,120,121,124,125,126,127])
 for(const key of Object.keys(screw)){
  const [link,n]=key.split('_'),id=Number(n)
  assembly(screw,link)(nodes[link],bright.has(id)?steel:[4,15,59,63].includes(id)?black:carbon,[id])
 }
 // MGN9C in the library is uncut 1200 mm stock. Stop at the support ends.
 for(const z of [-1,1])box(top,steel,78.5,-10.25,25.75*z,120,9,6.5)
 const guard=group(fork,'NjustGuard'+i)
 const support=assembly(steering,'fork')
 // Fixed outer race, impact guard, 6020 housing and its mounting plate.
 support(guard,carbon,[4,10,40,43])
 const seat=group(guard,'SteeringSeat'+i,66.97,108.175,-34.425)
 geo(seat,steel,steeringSeat())
 support(guard,black,[1])
 support(guard,steel,[0])
 // KA030 inner race carries the slides, drive motor, gearbox and tyre.
 const steer=group(fork,'ProvincialSteer'+i,67,0,-2.3)
 support(steer,carbon,[2,11],-67,0,2.3)
 support(steer,black,[5,24,26,32,33,35,37],-67,0,2.3)
 support(steer,steel,[3,6,8,9,15,16,18,19,20,22,23,25,28,29,30,31,34,36,38,39,41,42],-67,0,2.3)
 const mount=group(steer,'WheelBase'+i,66.861532-67,-37.4,-2.488634+2.3)
 mount.rotation.y=Math.atan2(.591743584,.806126250)
 const tyre=group(mount,'Omni'+i)
 tyre.userData.cad=steering.wheel_13[0]
 assembly(steering,'wheel')(tyre,rubber,[13])
 return {s,k,fork,tyre,arms:[top,bottom],adjust:angle=>screwPose(angle,nut,rod,1)}
}
