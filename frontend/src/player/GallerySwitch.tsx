import {Suspense,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {addAfterEffect,type RootState} from '@react-three/fiber';
import {useGLTF} from '@react-three/drei';
import {galleryAssets,PreviewBoundary,useReducedMotion} from '../RobotPreview';
import {useRobotScene} from '../customModels';
import {robotAssetUrl} from '../heavyConcept';
import type {RobotHardware} from '../types';

export type Selection={id:number;name?:string;skin?:string};

export function prefetchModel(model:RobotHardware){
  for(const asset of galleryAssets(model))useGLTF.preload(robotAssetUrl(asset));
}

function Template({asset}:{asset:string}){
  useRobotScene(asset);
  return null;
}

// Suspense commits this effect only when all the templates, including occlusion, are ready.
function Ready({view,commit}:{view?:RootState;commit:(still?:HTMLCanvasElement)=>void}){
  useLayoutEffect(()=>{
    if(!view||view.gl.getContext().isContextLost()){commit();return;}
    // Copy once, immediately after WebGL draws and before its drawing buffer is discarded.
    // No persistent framebuffer, second WebGL renderer or second set of input handlers.
    const cancel=addAfterEffect(()=>{
      cancel();
      const source=view.gl.domElement,still=document.createElement('canvas');
      still.width=source.width;still.height=source.height;
      const ctx=still.getContext('2d');
      if(!ctx){commit();return;}
      ctx.drawImage(source,0,0);
      commit(still);
    });
    view.invalidate();
    return cancel;
  },[view,commit]);
  return null;
}

export function useGallerySwitch(initial:Selection,resolve:(item:Selection)=>RobotHardware){
  const [active,setActive]=useState(initial);
  const [target,select]=useState(initial);
  const [drawn,setDrawn]=useState<Selection>();
  const [attempt,retry]=useState(0);
  const main=useRef<HTMLElement>(null),view=useRef<RootState>(undefined);
  const frozen=useRef<HTMLCanvasElement>(undefined);
  const reduced=useReducedMotion();
  const switching=active.id!==target.id||active.name!==target.name||active.skin!==target.skin;
  const assets=target.name?[]:galleryAssets(resolve(target));
  const ready=drawn===active;
  const sameModel=active.id===target.id&&active.name===target.name;
  const sameScene=sameModel&&resolve(active).asset===resolve(target).asset;
  // Dual / triple friction wheels already have a continuous mechanical exchange.
  const exchange=sameModel&&assets.length===2;
  const fadeIn=useRef<Animation>(undefined);

  useLayoutEffect(()=>{
    const still=frozen.current,stage=main.current?.querySelector('.bay-stage');
    if(!still||!stage)return;
    still.className='atlas-still';
    still.setAttribute('aria-hidden','true');
    stage.append(still);
    stage.classList.add('atlas-wait-frame');
    return ()=>{
      stage.classList.remove('atlas-wait-frame');
      still.remove();
      fadeIn.current?.cancel();
      fadeIn.current=undefined;
    };
  },[active]);

  function onDraw(frame:RootState){
    view.current=frame;
    setDrawn(active);
    const still=frozen.current;
    if(!still)return;
    frozen.current=undefined;
    still.parentElement?.classList.remove('atlas-wait-frame');
    if(reduced){still.remove();return;}
    const timing={duration:240,easing:'ease-in-out'};
    fadeIn.current=frame.gl.domElement.animate([{opacity:0},{opacity:1}],timing);
    const fade=still.animate([{opacity:1},{opacity:0}],timing);
    fade.onfinish=()=>still.remove();
  }

  function failed(){
    view.current=undefined;
    frozen.current?.parentElement?.classList.remove('atlas-wait-frame');
    frozen.current?.remove();
    frozen.current=undefined;
    setDrawn(active);
  }

  // Coalesce key repeat before starting another parse. Already visible rigs stay interactive.
  const [queued,queue]=useState(target);
  useEffect(()=>{
    if(!switching)return;
    const timer=setTimeout(()=>queue(target),45);
    return ()=>clearTimeout(timer);
  },[switching,target]);
  const prepare=switching&&queued===target&&<PreviewBoundary key={JSON.stringify([target,attempt])} onRetry={()=>{
    for(const asset of assets)useGLTF.clear(robotAssetUrl(asset));
    retry(n=>n+1);
  }}>
    <Suspense fallback={null}>
      {assets.map(asset=><Template key={asset} asset={asset}/>)}
      {ready&&<Ready view={reduced||sameScene||exchange?undefined:view.current} commit={still=>{
        if(sameScene)setDrawn(target);
        frozen.current=still;
        setActive(target);
      }}/>}
    </Suspense>
  </PreviewBoundary>;
  return {active,target,select,main,onDraw,failed,prepare,idle:ready&&!switching};
}
