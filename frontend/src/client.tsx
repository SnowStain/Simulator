import {createRoot} from 'react-dom/client';
import {RoomFinder} from './player/RoomFinder';
import {roomAddress} from './player/Multiplayer';
import './launcher.css';
import './player/identity.css';
import './player/menu.css';

createRoot(document.getElementById('root')!).render(
  <main className="bay-dialog multiplayer"><div className="network-content">
    <header><div className="bay-overline"><i/>ARTINX　/　SOUL</div>
      <h2>加入比赛</h2><p>地图、模型和声音从本机读取。异地训练请粘贴主持人提供的 HTTPS 地址。</p>
    </header>
    <RoomFinder discovery parse={roomAddress} installed/>
  </div></main>
);
