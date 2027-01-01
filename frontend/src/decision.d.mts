export function askSoul(title:string,detail:string,action:string,cancel?:string,kind?:'notice'|'danger'|'delete'|'update'):Promise<boolean>;
export function listenForUpdates(host:Window):void;
