import {nightlyBackup} from "./lib/shop-backup.js";
export default {async scheduled(controller,env,ctx){ctx.waitUntil(nightlyBackup(env));}};
