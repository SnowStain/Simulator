import type {Frame,Robot,TeamId} from '../types';
import {unitsOnBoard} from '../types';
import {Patrol} from './patrol';
import {Defense} from './defense';
import {Navigator,course,dist,xy,local,zone,other,tunnelFit,rm26,type Point} from './routes';

export type TeamOrder={job:string;points:Point[];focus:string|null;fire_target?:string|null;watch:Point|null;visible:string[];pursue?:string;reserve?:number;save_for_heavy?:boolean;
  defer_reload?:boolean;refill_at?:Point;crossfire_interval?:number;plates?:Record<string,{id:string;face:number;point:[number,number,number]}>};
type Station={team:TeamId;kind:'resource';units:number;pick_point:number[];pick_dir:number[]}
  |{team:TeamId;kind:'workbench';dock_point:Point};
type PlayerField={field_geometry:{fixtures:Station[]}};
const home:Point[]=[[10.8,6.25],[10.8,9.35]];
const away:Point[]=[[17.2,5.65],[17.2,8.75]];
const support:Point[]=[[15.35,10.1],[13.85,4.8],[16.1,4.65]];
const siege:Point[]=[[19.85,5.45],[20.05,9.4],[22.25,6.1]];
const stay:Point=[0,0];
export function refillPost(f:Frame,r:Robot,limit:number,mission?:Mission){
  if(!f.positions||r.weak||r.role==='sentry')return;
  let best:Point|undefined;
  for(const owner of [r.team,other(r.team)]){
    const id=owner+'_outpost',post=f.positions[id];
    if(post?.controller!==r.team||post.control!=='full')continue;
    const p=zone(f.court,id);
    if(r.role==='heavy')p[0]+=owner==='red'?.18:-.18;
    p[1]+=owner==='red'?-.8:.8;
    const d=dist(xy(r),p);
    if(d>=limit)continue;
    if(mission&&!(mission.job==='recover'&&mission.goal&&dist(p,mission.goal)<.01)
      &&!course(f,r).plan(r,p,f.robots).length)continue;
    best=p;
    limit=d;
  }
  return best;
}
// Match the native ground controller. A squad is assigned one station until
// the commander changes the allowed points. Patrols can cycle between stops.
export const stations=new Set(['rally','regroup','capture','push','hold','cover','bypass','breach',
  'raid','siege','open','escort','disrupt','suppress','demolish','pin_low','pin_high','artillery']);

function pointInfantry(f:Frame,friends:Robot[]){
  const infantry=friends.filter(m=>m.role==='infantry').map(robot=>({robot,fit:tunnelFit(f,robot)}));
  // Existing lineups keep their original slot order. When a new folding
  // chassis joins, choose the quicker fold, then the larger roof clearance.
  const compareFit=infantry.some(({robot})=>rm26(robot));
  infantry.sort((a,b)=>Number(!!b.fit)-Number(!!a.fit)||
    (compareFit&&a.fit&&b.fit?a.fit.seconds-b.fit.seconds||b.fit.clearance-a.fit.clearance:0)||
    a.robot.slot-b.robot.slot);
  return infantry[0]?.robot;
}

// State belongs to one seat in one match. Keep the approach stable through
// fire, short contests and folds. Dwell starts on arrival, never on dispatch.
export class Mission{
  nav=new Navigator();
  defense=new Defense();
  healing=false;
  servicing=false;
  refillSince?:number;
  readonly patrol=new Patrol();
  job='';
  goal?:Point;
  private since=0;
  private arrived?:number;
  private index=0;
  private grabbing=false;
  private load=0;
  private rackSince=0;
  private firstDeparture?:number;
  private outboundSeconds?:number;
  private rackRetry=0;
  private parking?:Point;
  private retry=0;
  private progress='';
  private lastProgress=0;
  private retreat=0;
  private centering=false;
  private gripAdjust=0;

  openingBurst(now:number){return this.job==='siege'&&now-this.since<2.5;}

  decide(f:Frame,r:Robot,resupply=false,runeGoal?:Point,order?:TeamOrder){
    const a=f.court,team=r.team,enemy=other(team),now=f.time;
    this.servicing=false;
    if(r.role==='sentry'&&r.commander_marker){
      const action=this.patrol.drive(f,r);
      if(action){
        if(this.job!=='patrol'){this.job='patrol';this.nav=new Navigator();this.goal=undefined;}
        return action;
      }
    }
    if(r.role==='heavy'&&!r.weak&&!((order?.job==='siege'||order?.job==='demolish'||order?.job==='artillery'||order?.job==='suppress')&&r.launcher==='installed')){
      const action=this.transport(f,r);
      if(action){this.servicing=true;return action;}
    }
    const friends=f.robots.filter(m=>m.team===team&&m.alive&&!m.weak&&m.role!=='aerial');
    const lead=pointInfantry(f,friends);
    const guard=r.role==='sentry',defend=f.positions![team+'_outpost'],attack=f.positions![enemy+'_outpost'];
    const captured=attack.controller===team;
    const covered=friends.some(m=>m.id!==r.id&&defend.zones.some(id=>m.last_raw_zones?.includes(id)));
    const contest=defend.controller!==team||defend.control!=='full'||defend.active.includes(enemy);
    const base=f.positions![team+'_base'];
    const tunnel=tunnelFit(f,r);
    const choose=(job:string,points:Point[])=>{
      if(this.nav.crossing&&this.goal)return this.goal;
      if(order&&stations.has(job)&&this.goal){
        const current=points.findIndex(p=>dist(local(a,team,p),this.goal!)<.01);
        if(current>=0){
          if(this.job!==job)this.since=now;
          this.job=job;
          this.index=current;
          return this.goal;
        }
      }
      if(job!==this.job||!this.goal||!points.some(p=>dist(local(a,team,p),this.goal!)<.01)){
        this.job=job;this.index=0;this.since=now;this.arrived=undefined;
        // A useful flank can be on this side of the next tunnel. Count the
        // route to each objective, including both transitions for every roof.
        if(rm26(r)&&tunnel&&(job==='flank'||job==='relieve'||job==='pin_low'||job==='pin_high'||job==='push')){
          const graph=course(f,r),start=xy(r),speed=r.speed_reference_mps!;
          let best=Infinity;
          points.forEach((p,i)=>{
            const path=graph.plan(r,local(a,team,p),f.robots);
            if(!path.length)return;
            const time=path.reduce((sum,leg,k)=>{
              const from=k?path[k-1].to:start;
              return sum+graph.cost(from,leg.to)/speed+(leg.link==='tunnel'?2*tunnel.seconds:0);
            },0);
            if(time<best){best=time;this.index=i;}
          });
        }
      }else{
        if(dist(xy(r),this.goal)<.4)this.arrived??=now;
        const occupying=['base','recover_post','relieve','capture','defend'].includes(job)&&this.arrived!==undefined;
        if(points.length>1&&(occupying?now-this.arrived!>=5:now-(this.arrived??now)>4.8||now-this.since>19)){
          this.index=(this.index+1)%points.length;this.since=now;this.arrived=undefined;
        }
      }
      return this.goal=local(a,team,points[this.index]);
    };
    let goal:Point;
    const firingRune=runeGoal&&f.runes?.[team]?.status==='activating'&&!this.nav.crossing&&!r.weak;
    if(!firingRune&&(r.weak||resupply)){
      const homeShop:Point=guard?[2.1,12.48]:[1.65,13.45];
      const post=!this.healing&&refillPost(f,r,dist(xy(r),local(a,team,homeShop)),this);
      goal=choose('recover',[post?local(a,team,post):homeShop]);
    }
    else if(!firingRune&&order&&['base','open','disrupt','suppress','demolish','artillery'].includes(order.job))goal=choose(order.job,order.points);
    else if(!firingRune&&!order&&(guard||r!==lead)&&(base.controller!==team||base.active.includes(enemy)))goal=choose('base',[[3.85,7.5],[3.2,6.15],[3.2,8.85]]);
    else if(runeGoal&&(!this.nav.crossing||!this.goal)){
      this.job='rune';
      this.goal=goal=runeGoal;
      if(dist(xy(r),goal)<=.30)this.nav=new Navigator();
    }
    else if(order?.refill_at)goal=choose(order.job,[order.refill_at]);
    else if(order?.job==='siege'&&r.role==='infantry'&&r.ammo>0&&order.points.length===1
        &&f.bases[enemy].armor_open&&r.last_raw_zones?.includes(enemy+'_base')){
      const lane=order.points[0],sight:Point=[23.98,lane[1]<7.5?7.28:7.72];
      const shifted=this.goal&&dist(this.goal,local(a,team,sight))<.01;
      const stalled=dist(xy(r),local(a,team,lane))<.35&&Math.hypot(r.vx,r.vy)<.25
        &&now-(r.last_shot_time??-1e9)>1.2&&r.heat+20<=r.max_heat&&order.fire_target===enemy+'_base';
      goal=choose(order.job,shifted||stalled?[sight]:order.points);
    }
    else if(order)goal=choose(order.job,order.points);
    else if(guard&&rm26(r)&&tunnel&&!contest&&covered&&attack.active.includes(team))
      goal=captured&&f.bases[enemy].armor_open?choose('siege',siege):choose('support',support);
    else if(guard)goal=choose('defend',home);
    // A sentry may move in and out of the zone while it is contested.
    // Finish an assigned relief before leaving for the far side again.
    else if(contest&&r!==lead&&(!covered||rm26(r)&&this.job==='relieve'))goal=choose('relieve',home);
    else if(captured&&f.bases[enemy].armor_open&&r!==lead)goal=choose('siege',siege);
    else if(r===lead)goal=choose(captured?'hold':'capture',away);
    else if(tunnel){
      const deck=a.terrain.find(t=>t.id===enemy+'_trapezoid')!;
      goal=choose('flank',[local(a,team,[deck.x+deck.w/2,deck.y+deck.h/2]),...support]);
    }else goal=choose('support',support);
    // The heavy crosses the 4-seat's spawn lane on its way to the resource rack.
    if(r.role==='infantry'&&(now<1.2||r.slot===4&&now<3&&friends.some(m=>m.role==='heavy'&&
      dist(xy(r),xy(m))<1.6&&local(a,team,xy(m))[1]<9.55)))return {move:stay};
    return this.nav.drive(f,r,goal,this.job==='recover'&&r.role==='heavy'?.12:.23);
  }

  private transport(f:Frame,r:Robot){
    const a=f.court,team=r.team,now=f.time,core=f.assemblies[team],economy=f.teams[team];
    const done=economy.completed_difficulties??[];
    const fixtures=(a as typeof a&PlayerField).field_geometry.fixtures;
    const rack=fixtures.find(s=>s.team===team&&s.kind==='resource');
    const bench=fixtures.find(s=>s.team===team&&s.kind==='workbench');
    if(rack?.kind!=='resource'||bench?.kind!=='workbench')return;
    const active=['unloading','moving','inserting'].includes(core.stage);
    const level=active?core.difficulty:[1,2,3].find(i=>!done.includes(i));
    const travel=(goal:Point,tolerance:number)=>this.nav.drive(f,r,goal,tolerance);
    const stop={move:stay,brake:true};
    if(!active){
      if(r.launcher==='installing'||r.launcher==='unlocked'){
        this.job='install';this.goal=bench.dock_point;
        if(dist(xy(r),this.goal)<=.25)return {...stop,install_launcher:true};
        return travel(this.goal,.2);
      }
      if(!level||r.launcher==='installed'||r.launcher==='fitted')return;
      const [x,y]=rack.pick_point,[u,v]=rack.pick_dir,reach=r.arm_count===2?.48:.60;
      const stock=(economy as typeof economy&{energy_units_left:number}).energy_units_left;
      const cargo=unitsOnBoard(r);
      if(!stock&&!cargo)return;
      if(now<this.rackRetry&&!cargo)return;
      // The six dispenser bores have different heights and lateral offsets.
      // After the first load, use the remaining seats (same centres as pilot.tsx).
      // Freeze the stop until the grip has cleared the rack.
      const units=economy.resource_units??[],seats=units.filter(s=>s.available);
      const arm=f.robot_models?.[r.model_slot??r.slot]?.arm;
      const margin=arm?.grasp_tolerance_m;
      if(!this.grabbing){
        const centre=(i:number)=>seats.reduce((sum,s)=>sum+s.bore[i]+.075*s.axis[i],0)/seats.length;
        this.parking=r.arm_count===1&&seats.length>0&&seats.length<rack.units-1
          ?[centre(0)-u*reach,centre(1)-v*reach]:[x-u*reach,y-v*reach];
        if(r.dual_cargo&&arm&&margin&&units.length){
          // Match the host's docking assist. The centre column has to lie
          // on the side of the free bay for the return trip.
          const mean=(i:number)=>units.reduce((sum,s)=>sum+s.bore[i],0)/units.length;
          const cx=mean(0),cy=mean(1),[dx,dy]=units[0].feed;
          const forward=arm.base_m[0]+arm.limits[2][0]+arm.tool_length_m+margin/2;
          const [left,right]=r.dual_cargo.bays;
          const offset=(left==null)!==(right==null)&&seats.every(s=>Math.abs((s.bore[1]-cy)*dx-(s.bore[0]-cx)*dy)<margin)
            ?(left==null?1:-1)*margin*1.5:0;
          this.parking=[cx-dx*forward-dy*offset,cy-dy*forward+dx*offset];
        }
      }
      const pickup=this.parking!,gap=dist(xy(r),pickup);
      const load=r.dual_cargo&&level===1?4:level===3&&!r.dual_cargo?1:2;
      if(!cargo||cargo<load&&stock>0&&gap<1&&now>=this.rackRetry||r.unit_pickup&&r.unit_pickup.stage!=='carrying'){
        if(this.job!=='pickup'||gap>1||cargo>this.load)this.rackSince=now;
        if(now-this.rackSince>22&&!r.unit_pickup){
          this.rackRetry=now+15;this.grabbing=false;
          if(!cargo)return;
        }else{
          this.job='pickup';this.goal=pickup;
          const heading=Math.atan2(v,u);
          if(this.grabbing&&!r.unit_pickup&&cargo<=this.load)this.retry=now+.8;
          this.grabbing=!!r.unit_pickup;this.load=cargo;
          if(now<this.retry)return {...travel([pickup[0]-.4*u,pickup[1]-.4*v],.1),heading};
          if(r.dual_cargo&&margin&&gap<.35&&!this.nav.crossing){
            if(r.unit_pickup)return {...stop,heading,pick_unit:true};
            const dx=pickup[0]-r.x,dy=pickup[1]-r.y;
            if(gap>margin||Math.abs(dx*u+dy*v)>margin/2||!economy.resource_target&&gap>margin/4){
              const scale=Math.min(.6/gap,5)/r.speed_reference_mps!;
              return {move:[dx*scale,dy*scale] as Point,heading};
            }
            return {...stop,heading,pick_unit:!!economy.resource_target};
          }
          const onLane=Math.abs((r.x-pickup[0])*v-(r.y-pickup[1])*u)<=.05;
          const motion=gap<=.12&&onLane?stop:travel(pickup,.03);
          if(this.nav.crossing)return motion;
          return {...motion,heading,pick_unit:!!r.unit_pickup||gap<=.3&&onLane};
        }
      }
    }
    this.grabbing=false;
    this.job='assembly';
    const [x,y]=zone(a,team+'_assembly'),{x_axis:[fx,fy],y_axis:[sx,sy]}=a.assembly_frames![team];
    let work:Point=[x-.10*fx,y-.10*fy],heading=Math.atan2(fy,fx);
    const dual=r.model_slot===2712;
    if(dual){
      const {origin,initial_pose}=a.assembly_frames![team],front=dist(origin as Point,[x,y]);
      work=[origin[0]+front*fx+initial_pose[1]*sx,origin[1]+front*fy+initial_pose[1]*sy];
      heading=Math.atan2(-fy,-fx)+Math.PI/4;
    }
    if(level===3&&core.stage==='inserting'){
        // Follow the same P/Q grip as the desktop controller.
        const {origin}=a.assembly_frames![team],front=dist(origin as Point,[x,y]);
        const rad=(a:number)=>a*Math.PI/180;
        const [px,py,,theta,phi,alpha]=core.current_pose;
        const yaw=Math.atan2(fy,fx)+rad(theta),p=rad(core.flipped??0),q=rad(core.rotation);
        const tx=.169-core.inserted+.075,ty=-.208+(core.lifted??0),lever=Math.sin(p)*tx+Math.cos(p)*ty-.015;
        const out=Math.cos(p)*tx-Math.sin(p)*ty-.169,up=.015+Math.cos(q)*lever+.208,side=Math.sin(q)*lever;
        const lateral=Math.sin(rad(alpha))*up+Math.cos(rad(alpha))*side;
        const vertical=Math.cos(rad(alpha))*up-Math.sin(rad(alpha))*side;
        const horizontal=Math.sin(rad(phi))*out-Math.cos(rad(phi))*vertical;
        const gx=origin[0]+px*fx+py*sx+Math.cos(yaw)*horizontal-Math.sin(yaw)*lateral;
        const gy=origin[1]+px*fy+py*sy+Math.sin(yaw)*horizontal+Math.cos(yaw)*lateral;
        const offset=(gx-origin[0])*sx+(gy-origin[1])*sy;
        if(dual){
        const aligned:Point=[origin[0]+front*fx+offset*sx,origin[1]+front*fy+offset*sy];
        const rotating=['rotating','verifying','complete'].includes(core.operation);
        if(rotating)heading=Math.atan2(gy-r.y,gx-r.x)+Math.PI/4;
        const margin=core.requirements.tip_tolerance_m;
        const within=rotating&&dist(xy(r),[gx,gy])<=dist(aligned,[gx,gy])+margin;
        work=!within&&(core.blocked_reason==='arm_out_of_reach'||core.operation==='flipping')&&
          dist(xy(r),aligned)>margin?aligned:xy(r);
        }else{
          const offsets=[0,.08,.16,.24,.32,.4,.46];
          if(core.blocked_reason==='arm_out_of_reach'&&this.progress&&now-this.lastProgress>=1.5){
            this.gripAdjust=(this.gripAdjust+1)%offsets.length;
            this.lastProgress=now;
            this.centering=true;
          }
          if(this.gripAdjust){
            const travel=offsets[this.gripAdjust],along=Math.sign((gx-work[0])*sx+(gy-work[1])*sy)*travel;
            work=core.blocked_reason?[work[0]-Math.min(.05,travel)*fx+along*sx,work[1]-Math.min(.05,travel)*fy+along*sy]:xy(r);
          }
        }
    }else{
      this.gripAdjust=0;
    }
    if(core.stage==='inserting'){
      const progress=[core.difficulty,core.attempt,core.operation,core.operation_progress.toFixed(2),core.rotation.toFixed(1),core.confirm_progress_s.toFixed(2)].join('/');
      if(progress!==this.progress){this.lastProgress=now;this.progress=progress;}
      if(!this.gripAdjust&&now-this.lastProgress>5){this.retreat=now+.55;this.lastProgress=now;this.centering=true;}
      if(now<this.retreat)work=[work[0]+.16*fx,work[1]+.16*fy];
    }else{this.progress='';this.retreat=0;this.centering=false;}
    const unlock=f.rulebook_rules.assembly.unlock_times_s[level-1];
    const remaining=Math.max(unlock-now,core.repeat_cooldown_s);
    if(!active&&this.parking){
      const atRack=dist(xy(r),this.parking)<1;
      if(level===1&&this.outboundSeconds===undefined){
        if(atRack)this.firstDeparture=now;
        else if(dist(xy(r),work)<1&&this.firstDeparture!==undefined)this.outboundSeconds=now-this.firstDeparture;
      }
      if(level===3&&atRack&&remaining>(this.outboundSeconds??0)){
        this.job='staging';
        this.goal=this.parking;
        return {...stop,heading:Math.atan2(rack.pick_dir[1],rack.pick_dir[0])};
      }
    }
    // A loaded heavy already at the socket can wait on the plinth.
    if(!active&&(level===2||level===3)&&remaining>3&&dist(xy(r),work)<.4){
      this.job='staging';
      this.goal=xy(r);
      return {...stop,heading:r.model_slot===2711?heading:r.heading};
    }
    if(!active&&level===1&&remaining>3){
      this.job='staging';
      this.goal=[work[0]+.85*fx,work[1]+.85*fy];
      if(dist(xy(r),this.goal)>.18)return travel(this.goal,.16);
      return {...stop,heading};
    }
    const gap=dist(xy(r),work);
    this.goal=work;
    if(gap>.4||this.nav.crossing){
      const drive=travel(work,.1);
      return r.model_slot===2711&&gap<1.2&&!this.nav.crossing?{...drive,heading}:drive;
    }
    const tolerance=r.model_slot===2711&&(!active||this.centering)?.01:active&&now>this.retreat+1&&!(r.model_slot===2712&&level===3)?.1:.04;
    if(gap>tolerance){
      const scale=Math.min(.6/gap,4)/r.speed_reference_mps!;
      return {move:[(work[0]-r.x)*scale,(work[1]-r.y)*scale] as Point,heading};
    }
    if(now>=this.retreat)this.centering=false;
    if(active)return core.stage==='unloading'||now<this.retreat?{...stop,heading}:{...stop,heading,assembly_insert:true,assembly_lift:true,
      assembly_flip:true,assembly_confirm:true,assembly_rotate:core.cores[0].target_rotation};
    if(now>=unlock&&core.repeat_cooldown_s<=0)return {...stop,heading,assembly:level};
    return {...stop,heading};
  }
}
