import {useLayoutEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {batchStationUnits} from './matchBatches';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import {HEAVY_CONCEPT,heavyUnit,returnedSocket} from './heavyConcept';
import {liveAlpha} from './world';
import type {Frame,RenderFeed,ResourceUnit,TeamId} from './types';

const vec=([x,y,z]:number[])=>new THREE.Vector3(x,z,y);
// The pin and held models share local +X from opening to cap. Local +Z
// is the direction of lateral approach in the robot's tool frame.
export function stationUnitPose(unit:ResourceUnit,frame:Frame){
  const axis=vec(unit.axis).normalize(),feed=vec(unit.feed).normalize();
  const up=feed.clone().cross(axis).normalize();
  return {bore:vec(unit.bore).sub(new THREE.Vector3(frame.arena.width/2,0,frame.arena.height/2)),
    orientation:new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(axis,up,feed))};
}

export function returningInstance(f:Frame|null,previous:Frame|null,team:TeamId,alpha:number){
  if(!previous||!f||alpha>=1)return;
  const old=previous.robots.find(r=>r.team===team&&r.unit_pickup?.held&&r.unit_pickup.instance);
  const robot=old&&f.robots.find(r=>r.id===old.id&&r.model_asset===HEAVY_CONCEPT);
  return robot&&old?returnedSocket(f,old,robot)?.instance:undefined;
}

export function ResourceStation({frame,feed,team}:{frame:Frame;feed:MutableRefObject<RenderFeed>;team:TeamId}){
  const root=useRef<THREE.Group>(null);
  const poses=frame.teams[team].resource_units;
  const key=poses?.map(p=>p.instance).join(',');
  const objects=useMemo(()=> (poses??[]).map(unit=>{
    const object=heavyUnit(),seat=stationUnitPose(unit,frame);
    object.position.copy(seat.bore);
    object.quaternion.copy(seat.orientation);
    object.visible=unit.available;
    object.name='ResourceUnit-'+unit.instance;
    return {id:unit.instance,object};
  }),[key,frame.arena.width,frame.arena.height]);
  useLayoutEffect(()=>{if(root.current)return batchStationUnits(root.current);},[objects]);
  useFrame(()=>{
    const {frame:f,previous}=feed.current,units=f?.teams[team].resource_units;
    // During a cancellation the gripper owns the returning mesh until the
    // displayed sample reaches the restored socket. No change to availability.
    const returning=returningInstance(f,previous,team,liveAlpha(feed.current));
    for(const {object,id} of objects)object.visible=id!==returning&&!!units?.find(u=>u.instance===id)?.available;
  });
  return <group ref={root}>{objects.map(({object,id})=><primitive key={id} object={object}/>)}</group>;
}
