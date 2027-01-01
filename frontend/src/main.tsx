import {createRoot} from 'react-dom/client';
import './style.css';
import {Launcher} from './Launcher';
import {DefaultLoadingManager} from 'three';
import {gameUrl,playerWindow,touch,webBuild} from './mobile/device';
if(webBuild)DefaultLoadingManager.setURLModifier(gameUrl);
if(touch){
  (playerWindow() as Window&{soulBack?:()=>boolean}).soulBack=()=>{
    const dialog=document.querySelector('dialog[open]');
    if(dialog){dialog.dispatchEvent(new Event('cancel',{cancelable:true}));return true;}
    if(document.querySelector('.bay-wait [role="alert"],.soul-transfer [role="alert"]'))return false;
    if(document.querySelector('.bay-home .bay-modes')&&!document.querySelector('.soul-arrival'))return false;
    window.dispatchEvent(new KeyboardEvent('keydown',{code:'Escape',key:'Escape',cancelable:true}));
    return true;
  };
}
createRoot(document.getElementById('root')!).render(<Launcher/>);
