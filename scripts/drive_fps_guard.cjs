// A second active renderer makes the run unusable and competes with the
// player. Watch CPU deltas, not the mere presence of a parked desktop app.
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');

function loadMeter(ownPid){
  let previous,peak=0;
  return ({time,processes})=>{
    const next=new Map(processes.filter(([id])=>id!==ownPid));
    const last=previous;
    previous={time,usage:next};
    if(!last||time<=last.time)return null;
    let delta=0;
    for(const [id,total] of next){
      // A desktop client first appearing during a run has just started.
      if(!last.usage.has(id))return {busy:true,peak,reason:'another game process started'};
      delta+=Math.max(0,total-last.usage.get(id));
    }
    const cores=delta/(time-last.time);
    peak=Math.max(cores,peak);
    return {busy:cores>=0.65,peak,reason:'another game is active'};
  };
}

function watchDesktop(ownPid,onBusy){
  if(process.platform!=='win32')return {ready:Promise.resolve(),close(){},peak:null};
  const meter=loadMeter(ownPid);
  const command=`
    $ErrorActionPreference='Stop'
    $owner=[System.Diagnostics.Process]::GetProcessById(${process.pid})
    $elapsed=[System.Diagnostics.Stopwatch]::StartNew()
    while(-not $owner.HasExited){
      $rows=@()
      foreach($name in 'ARTINX-Soul','artinx-player'){
        foreach($item in [System.Diagnostics.Process]::GetProcessesByName($name)){
          try {$rows+=,@($item.Id,$item.TotalProcessorTime.TotalMilliseconds)}
          catch [System.InvalidOperationException] {}
          finally {$item.Dispose()}
        }
      }
      [Console]::WriteLine((ConvertTo-Json -Compress -Depth 4 -InputObject @{time=$elapsed.ElapsedMilliseconds;processes=$rows}))
      Start-Sleep -Milliseconds 1000
    }`;
  const probe=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
    {windowsHide:true,stdio:['ignore','pipe','inherit']});
  let closed=false,peak=0,resolveReady,rejectReady;
  const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
  const close=()=>{if(!closed){closed=true;probe.kill();}};
  function stop(error){
    if(closed)return;
    close();
    rejectReady(error);
    onBusy(error);
  }
  probe.once('error',stop);
  probe.once('exit',()=>stop(Error('Desktop activity monitor exited before the FPS run finished')));
  createInterface({input:probe.stdout}).on('line',line=>{
    if(closed)return;
    try{
      const reading=meter(JSON.parse(line));
      if(!reading)return;
      peak=reading.peak;
      if(reading.busy)stop(Error('FPS sample discarded: '+reading.reason+'. The player was left running.'));
      else resolveReady();
    }catch(error){stop(error);}
  });
  return {ready,close,get peak(){return +peak.toFixed(3);}};
}
module.exports={loadMeter,watchDesktop};
