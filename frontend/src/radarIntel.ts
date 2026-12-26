import type {Frame,RadarContact,TeamId} from './types';

// Optical tracking, vulnerability and the 10 Hz information wave are independent.
// Never substitute the render scene, a replay's raw station or the other side's feed.
export function readRadar(frame:Frame,team:TeamId){
  const station=frame.radar?.[team];
  const online=!!station?.online&&!station.sent_off&&frame.status==='running';
  const blocked=online&&station.blocked;
  const sample=online?station.wave:null;
  const wave=sample&&Number.isInteger(sample.tick)&&frame.tick>=sample.tick&&frame.tick-sample.tick<2?sample:null;
  const boost=online?Math.max(0,Math.ceil(station.until-frame.time)):0;
  function contact(id:string,slot:number):RadarContact|undefined{
    return [1,3,4,7].includes(slot)?wave?.robots[id]:undefined;
  }
  function track(id:string){return online?station.tracks[id]:undefined;}
  function exposure(id:string){
    const t=track(id);
    return !blocked&&t?.marked?t.vulnerability:0;
  }
  const count=wave?Object.keys(wave.robots).length:0;
  const effect=!online?(station?.sent_off?'雷达红牌':'雷达离线')
    :blocked?'受到干扰 · 易伤暂停':boost?'双倍易伤 '+boost+' s'
    :count?'雷达情报 '+count+' 台':'等待信息波';
  return {station,online,blocked,wave,boost,contact,track,exposure,effect};
}
export type RadarFeed=ReturnType<typeof readRadar>;
