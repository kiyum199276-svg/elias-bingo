
const PASSWORD_ITERATIONS = 100000;
function normalizePhone(value) {
  let phone = String(value || "").replace(/[\s()+.-]/g, "");
  if (/^251[79]\d{8}$/.test(phone)) phone = "0" + phone.slice(3);
  if (/^0[79]\d{8}$/.test(phone)) return phone;
  return "";
}
function randomHex(bytes = 32) {
  const data = new Uint8Array(bytes); crypto.getRandomValues(data);
  return Array.from(data, b => b.toString(16).padStart(2, "0")).join("");
}
async function hashPassword(password, saltHex, iterations = PASSWORD_ITERATIONS) {
  const salt = Uint8Array.from(saltHex.match(/.{2}/g).map(x => parseInt(x, 16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const safeIterations = Math.min(100000, Math.max(1, Number(iterations) || PASSWORD_ITERATIONS));
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2", hash:"SHA-256", salt, iterations:safeIterations}, key, 256);
  return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, "0")).join("");
}


const OWNER_PHONE = "0977320235";
const OWNER_ORIGIN = "https://elias-bingo.pages.dev";
function b64url(bytes) {
  let binary = ""; for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function fromB64url(value) {
  const raw = atob(value.replace(/-/g,"+").replace(/_/g,"/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function ownerToken(payload, secret) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig = await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(body));
  return body+"."+b64url(new Uint8Array(sig));
}
async function verifyOwnerToken(token, secret) {
  try {
    const [body,signature] = String(token||"").split(".");
    if (!body || !signature) return false;
    const key = await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
    const valid = await crypto.subtle.verify("HMAC",key,fromB64url(signature),new TextEncoder().encode(body));
    if (!valid) return false;
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    return payload.phone===OWNER_PHONE && payload.exp>Date.now();
  } catch { return false; }
}
async function readSignedPayload(token, secret) {
  try {
    const [body,signature] = String(token||"").split(".");
    if (!body || !signature) return null;
    const key = await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
    const valid = await crypto.subtle.verify("HMAC",key,fromB64url(signature),new TextEncoder().encode(body));
    if (!valid) return null;
    return JSON.parse(new TextDecoder().decode(fromB64url(body)));
  } catch { return null; }
}
async function verifyAdminSession(token, secret, gameId) {
  const payload=await readSignedPayload(token,secret);
  return payload && payload.role==="admin" && payload.gameId===gameId && payload.phone && payload.exp>Date.now() ? payload : null;
}
function ownerJson(data,status=200) {
  return new Response(status===204?null:JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Access-Control-Allow-Origin":OWNER_ORIGIN,"Access-Control-Allow-Headers":"Authorization, Content-Type","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Vary":"Origin"}});
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/owner/") || url.pathname === "/admin/login" || request.method === "OPTIONS") {
      if (request.method === "OPTIONS") return ownerJson({},204);
      if (url.pathname === "/admin/login" && request.method === "POST") {
        if (!env.OWNER_SESSION_SECRET) return ownerJson({error:"Admin login is not configured. Owner session secret is missing."},503);
        let body={}; try { body=await request.json(); } catch {}
        const phone=normalizePhone(body.phone), password=String(body.password||"");
        if (!phone || password.length<8) return ownerJson({error:"Enter a valid phone number and password."},400);
        const registryId=env.OWNER_REGISTRY.idFromName("global");
        const rateResponse=await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-rate?phone="+encodeURIComponent(phone));
        const rateState=await rateResponse.json().catch(()=>({locked:false}));
        if(rateState.locked)return ownerJson({error:"Too many sign-in attempts. Try again in 15 minutes."},429);
        const accountResponse=await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-get",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({phone})});
        const account=await accountResponse.json().catch(()=>null);
        const gameId=String(account?.gameId||"");
        if (!accountResponse.ok || !account || !account.active || !/^[A-Za-z0-9_-]{3,80}$/.test(gameId)) return ownerJson({error:"Admin account is not active or has not been assigned a valid Game ID."},401);
        const attempt=await hashPassword(password,account.salt,account.iterations);
        if (attempt!==account.passwordHash) {
          await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-failed",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({phone,failedAt:Date.now()})});
          return ownerJson({error:"Phone number or password is incorrect."},401);
        }
        await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-touch",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({phone,gameId,lastLoginAt:Date.now()})});
        const token=await ownerToken({role:"admin",phone,gameId,ver:Number(account.authVersion)||0,exp:Date.now()+8*60*60*1000},env.OWNER_SESSION_SECRET);
        return ownerJson({token,gameId,expiresIn:28800});
      }
      if (url.pathname === "/owner/login" && request.method === "POST") {
        if (!env.OWNER_PASSWORD || !env.OWNER_SESSION_SECRET) return ownerJson({error:"Owner login is not configured yet. Set OWNER_PASSWORD and OWNER_SESSION_SECRET in Cloudflare Worker secrets."},503);
        let body={}; try { body=await request.json(); } catch {}
        const phone=normalizePhone(body.phone), password=String(body.password||"");
        if (phone!==OWNER_PHONE || password!==env.OWNER_PASSWORD) return ownerJson({error:"Phone number or password is incorrect."},401);
        const token=await ownerToken({phone:OWNER_PHONE,exp:Date.now()+8*60*60*1000},env.OWNER_SESSION_SECRET);
        return ownerJson({token,expiresIn:28800});
      }
      const auth=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
      if (!env.OWNER_SESSION_SECRET || !await verifyOwnerToken(auth,env.OWNER_SESSION_SECRET)) return ownerJson({error:"Owner login required."},401);
      if (url.pathname === "/owner/player-password-reset" && request.method === "POST") {
        let body={};try{body=await request.json()}catch{}
        const gameId=String(body.gameId||"").trim(),phone=normalizePhone(body.phone),temporaryPassword=String(body.temporaryPassword||"");
        if(!/^[A-Za-z0-9_-]{3,80}$/.test(gameId)||!phone||temporaryPassword.length<8||temporaryPassword.length>128)return ownerJson({error:"Enter a valid Game ID, player phone number, and temporary password (8 to 128 characters)."},400);
        const id=env.BINGO_ROOMS.idFromName(gameId);
        const response=await env.BINGO_ROOMS.get(id).fetch("https://room/owner-reset-player-password",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({phone,temporaryPassword})});
        const data=await response.json().catch(()=>({error:"Could not reset the player password."}));
        return ownerJson(data,response.status);
      }
      if (url.pathname === "/owner/admins" && request.method === "GET") {
        const registryId=env.OWNER_REGISTRY.idFromName("global");
        const response=await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-list");
        return ownerJson(await response.json(),response.status);
      }
      if (url.pathname === "/owner/finance" && request.method === "GET") {
        const month=String(url.searchParams.get("month")||new Date().toISOString().slice(0,7));
        if(!/^\d{4}-\d{2}$/.test(month))return ownerJson({error:"Invalid month."},400);
        const registryId=env.OWNER_REGISTRY.idFromName("global");
        const response=await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/finance?month="+encodeURIComponent(month));
        return ownerJson(await response.json(),response.status);
      }
      if (url.pathname === "/owner/admins" && request.method === "POST") {
        let body={}; try { body=await request.json(); } catch {}
        const phone=normalizePhone(body.phone), password=String(body.password||""), gameId=String(body.gameId||"").trim();
        if (!phone || password.length<8 || password.length>128 || !/^[A-Za-z0-9_-]{3,80}$/.test(gameId)) return ownerJson({error:"Enter a valid phone number, password (8+ characters), and Game ID."},400);
        const salt=randomHex(16), passwordHash=await hashPassword(password,salt);
        const registryId=env.OWNER_REGISTRY.idFromName("global");
        const response=await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-create",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({phone,gameId,salt,passwordHash,iterations:PASSWORD_ITERATIONS,active:true,createdAt:Date.now()})});
        return ownerJson(await response.json(),response.status);
      }
      if (url.pathname === "/owner/admins/update" && request.method === "POST") {
        let body={}; try { body=await request.json(); } catch {}
        const phone=normalizePhone(body.phone), action=String(body.action||""), gameId=String(body.gameId||"");
        if (!phone || !["enable","disable","reset-password"].includes(action)) return ownerJson({error:"Invalid Admin update request."},400);
        let passwordData={};
        if(action==="reset-password"){
          const password=String(body.password||"");
          if(password.length<8||password.length>128)return ownerJson({error:"New password must be 8 to 128 characters."},400);
          const salt=randomHex(16);passwordData={salt,passwordHash:await hashPassword(password,salt),iterations:PASSWORD_ITERATIONS};
        }
        const registryId=env.OWNER_REGISTRY.idFromName("global");
        const response=await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-update",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({phone,gameId,action,...passwordData,updatedAt:Date.now()})});
        return ownerJson(await response.json(),response.status);
      }
      if (url.pathname === "/owner/games" && request.method === "GET") {
        const id=env.OWNER_REGISTRY.idFromName("global");
        const response=await env.OWNER_REGISTRY.get(id).fetch("https://registry/list");
        return new Response(response.body,{status:response.status,headers:{"Content-Type":"application/json; charset=utf-8","Access-Control-Allow-Origin":OWNER_ORIGIN,"Access-Control-Allow-Headers":"Authorization, Content-Type","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Vary":"Origin"}});
      }
      if (url.pathname === "/owner/game" && request.method === "GET") {
        const gameId=String(url.searchParams.get("gameId")||"").trim();
        if (!/^[A-Za-z0-9_-]{3,80}$/.test(gameId)) return ownerJson({error:"Invalid Game ID."},400);
        const id=env.BINGO_ROOMS.idFromName(gameId);
        const response=await env.BINGO_ROOMS.get(id).fetch("https://room/owner-snapshot");
        const data=await response.json().catch(()=>({error:"Could not read game information."}));
        return ownerJson(data,response.status);
      }
      return ownerJson({error:"Owner endpoint not found."},404);
    }
    if (url.pathname === "/") return new Response("ELIAS BINGO SERVER ONLINE");
    if (url.pathname.startsWith("/room/")) {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket connection required", { status: 426 });
      const roomId = decodeURIComponent(url.pathname.slice("/room/".length));
      if (!roomId) return new Response("Missing Game ID", { status: 400 });
      const registryId=env.OWNER_REGISTRY.idFromName("global");
      await env.OWNER_REGISTRY.get(registryId).fetch("https://registry/register",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({gameId:roomId})});
      const id = env.BINGO_ROOMS.idFromName(roomId);
      return env.BINGO_ROOMS.get(id).fetch(request);
    }
    return new Response("Not found", { status: 404 });
  }
};

export class BingoRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.ready = this.ctx.blockConcurrencyWhile(async () => {
      this.roomState = await this.ctx.storage.get("roomState");
      this.adminToken = await this.ctx.storage.get("adminToken") || null;
      if (!this.roomState) {
        this.roomState = { gameId: null, status: "waiting", calledNumbers: [], pattern: "", patternName: "", patternMode: "auto", autoStartEnabled: false, autoStartStartedAt: 0, autoStartCompletedAt: 0, depositConfig: {enabled:false,amount:0,currency:"ETB",method:"Telebirr",account:""}, deposits: {}, players: {}, cards: {}, updatedAt: Date.now() };
        await this.ctx.storage.put("roomState", this.roomState);
      }
      if (!this.roomState.players) this.roomState.players = {};
      if (!this.roomState.cards) this.roomState.cards = {};
      if (!this.roomState.claims) this.roomState.claims = {};
      if (!this.roomState.withdrawals) this.roomState.withdrawals = {};
      if (!Number.isFinite(Number(this.roomState.cardPrice))) this.roomState.cardPrice = 0;
      if (!Number.isFinite(Number(this.roomState.roundSalesTotal))) this.roomState.roundSalesTotal = 0;
    });
  }

  async fetch(request) {
    await this.ready;
    const requestUrl = new URL(request.url);
    if (requestUrl.pathname === "/owner-reset-player-password" && request.method === "POST") {
      let body={};try{body=await request.json()}catch{}
      const phone=normalizePhone(body.phone),temporaryPassword=String(body.temporaryPassword||"");
      if(!phone||temporaryPassword.length<8||temporaryPassword.length>128)return new Response(JSON.stringify({error:"Invalid phone number or temporary password."}),{status:400,headers:{"Content-Type":"application/json"}});
      const key="playerAccount:"+phone,legacyKey="playerAccount:251"+phone.slice(1);
      const account=await this.ctx.storage.get(key)||await this.ctx.storage.get(legacyKey);
      if(!account)return new Response(JSON.stringify({error:"No registered player found with that phone number in this game."}),{status:404,headers:{"Content-Type":"application/json"}});
      const salt=randomHex(16);account.salt=salt;account.passwordHash=await hashPassword(temporaryPassword,salt);account.iterations=PASSWORD_ITERATIONS;account.mustChangePassword=true;account.passwordResetAt=Date.now();
      await this.ctx.storage.put(key,account);
      return new Response(JSON.stringify({ok:true,message:"Player password reset. The player must change the temporary password after logging in."}),{headers:{"Content-Type":"application/json"}});
    }
    if (requestUrl.pathname === "/owner-snapshot" && request.method === "GET") {
      const players=Object.entries(this.roomState.players||{}).map(([playerId,p])=>({
        playerId,name:String(p.name||"Player"),walletBalance:Number(p.walletBalance)||0,
        approvedCards:Array.isArray(p.approvedCards)?p.approvedCards.length:0,
        joinedAt:Number(p.joinedAt)||0,lastLoginAt:Number(p.lastLoginAt)||0,
        depositApproved:!!p.depositApproved
      }));
      const deposits=Object.values(this.roomState.deposits||{}).map(d=>({playerName:String(d.playerName||""),amount:Number(d.amount)||0,status:String(d.status||""),createdAt:Number(d.createdAt)||0,method:String(d.method||""),currency:String(d.currency||"ETB")}));
      const withdrawals=Object.values(this.roomState.withdrawals||{}).map(w=>({playerName:String(w.playerName||""),amount:Number(w.amount)||0,status:String(w.status||""),createdAt:Number(w.createdAt)||0,method:String(w.method||""),currency:String(w.currency||"ETB")}));
      const sumByCurrency=(items,acceptedStatuses)=>{
        const totals={};
        for(const item of items){
          const currency=String(item.currency||"ETB").slice(0,8);
          if(!totals[currency]) totals[currency]={count:0,amount:0,pendingCount:0,pendingAmount:0};
          const amount=Number(item.amount)||0;
          if(item.status==="pending"){totals[currency].pendingCount++;totals[currency].pendingAmount+=amount;}
          if(acceptedStatuses.includes(item.status)){totals[currency].count++;totals[currency].amount+=amount;}
        }
        return totals;
      };
      const walletTotal=players.reduce((sum,p)=>sum+(Number(p.walletBalance)||0),0);
      const financials={walletBalanceETB:walletTotal,depositTotals:sumByCurrency(deposits,["approved"]),withdrawalTotals:sumByCurrency(withdrawals,["approved","paid"]),pendingWithdrawals:withdrawals.filter(w=>w.status==="pending").length};
      return new Response(JSON.stringify({gameId:this.roomState.gameId,gameRound:Number(this.roomState.gameRound)||0,cardPrice:Number(this.roomState.cardPrice)||0,players,deposits,withdrawals,financials,updatedAt:Number(this.roomState.updatedAt)||0}),{headers:{"Content-Type":"application/json"}});
    }
    const gameId = decodeURIComponent(requestUrl.pathname.slice("/room/".length));
    if (!this.roomState.gameId) { this.roomState.gameId = gameId; await this.saveState(); }
    if (this.roomState.gameId !== gameId) return new Response("Game ID mismatch", { status: 404 });
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ type: "ROOM_STATE", data: this.roomState }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(sender, message) {
    await this.ready;
    let data;
    try { data = JSON.parse(String(message)); }
    catch { sender.send(JSON.stringify({ type: "ERROR", message: "Invalid JSON" })); return; }
    let currentAdmin=null;try{currentAdmin=sender.deserializeAttachment();}catch{}
    if(currentAdmin?.role==="admin" && currentAdmin.authType==="account"){
      const registryId=this.env.OWNER_REGISTRY.idFromName("global");
      const check=await this.env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-active?phone="+encodeURIComponent(currentAdmin.adminPhone||"")+"&gameId="+encodeURIComponent(this.roomState.gameId||""));
      const state=await check.json().catch(()=>({active:false}));
      if(!check.ok||!state.active||Number(state.authVersion)!==Number(currentAdmin.authVersion)){sender.send(JSON.stringify({type:"ERROR",message:"This Admin account is disabled or its password was reset. Sign in again."}));return;}
    }
    if (data.type === "GET_STATE") {
      sender.send(JSON.stringify({ type: "ROOM_STATE", data: this.roomState })); return;
    }
    if (data.type === "PING") { sender.send(JSON.stringify({ type: "PONG" })); return; }
    const accountRequiredActions = new Set(["PLAYER_PURCHASE_CARDS","DEPOSIT_REQUEST","BINGO_CLAIM","PLAYER_WITHDRAWAL_REQUEST"]);
    if (accountRequiredActions.has(data.type)) {
      let session = null; try { session = sender.deserializeAttachment(); } catch {}
      if (session?.role !== "player" || !session.phone) { sender.send(JSON.stringify({type:"ERROR",message:"Please log in with your phone number and password first."})); return; }
      const account = await this.ctx.storage.get("playerAccount:" + session.phone);
      if (!account || account.playerId !== session.playerId) { sender.send(JSON.stringify({type:"ERROR",message:"Player account session is no longer valid. Please log in again."})); return; }
      if (account.mustChangePassword) { sender.send(JSON.stringify({type:"ERROR",message:"Your password was reset. Change your password before continuing."})); return; }
    }
    if (data.type === "ADMIN_AUTH") {
      const token = String(data.token || "");
      if (token.length < 24) { sender.send(JSON.stringify({type:"ERROR",message:"Invalid admin key"})); return; }
      const accountSession=await verifyAdminSession(token,this.env.OWNER_SESSION_SECRET,this.roomState.gameId);
      if(accountSession){
        const registryId=this.env.OWNER_REGISTRY.idFromName("global");
        const activeResponse=await this.env.OWNER_REGISTRY.get(registryId).fetch("https://registry/admin-active?phone="+encodeURIComponent(accountSession.phone)+"&gameId="+encodeURIComponent(this.roomState.gameId||""));
        const activeState=await activeResponse.json().catch(()=>({active:false}));
        if(!activeResponse.ok||!activeState.active||Number(activeState.authVersion)!==Number(accountSession.ver)){
          sender.send(JSON.stringify({type:"ERROR",message:"Admin account is disabled or its password was reset. Sign in again."}));return;
        }
        try { sender.serializeAttachment({role:"admin",adminPhone:accountSession.phone,authVersion:Number(accountSession.ver)||0,authType:"account"}); } catch {}
        sender.send(JSON.stringify({type:"ADMIN_AUTH_OK"}));
        return;
      }
      if (!this.adminToken) {
        this.adminToken = token;
        await this.ctx.storage.put("adminToken", token);
      }
      if (this.adminToken !== token) { sender.send(JSON.stringify({type:"ERROR",message:"Admin key rejected"})); return; }
      try { sender.serializeAttachment({role:"admin",authType:"legacy"}); } catch {}
      sender.send(JSON.stringify({type:"ADMIN_AUTH_OK"}));
      return;
    }
    if (data.type === "ADMIN_START_NEW_ROUND") {
      let role = null;
      try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      this.roomState.gameRound = (Number(this.roomState.gameRound) || 0) + 1;
      this.roomState.autoStartCompletedAt = 0;
      this.roomState.autoStartStartedAt = 0;
      this.roomState.roundSalesTotal = 0;
      this.roomState.calledNumbers = [];
      this.roomState.cards = {};
      for (const player of Object.values(this.roomState.players || {})) {
        player.approvedCards = [];
        player.pendingCards = [];
        player.selectedCards = [];
        player.selectedCard = null;
      }
      this.roomState.claims = {};
      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"NEW_ROUND_STARTED",gameRound:this.roomState.gameRound}));
      return;
    }
    if (data.type === "ADMIN_SET_CARD_PRICE") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const price = Number(data.price);
      if (!Number.isFinite(price) || price <= 0 || price > 100000000) { sender.send(JSON.stringify({type:"ERROR",message:"Enter a valid price per card"})); return; }
      this.roomState.cardPrice = price; await this.saveState(); this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"CARD_PRICE_SAVED",price})); return;
    }
    if (data.type === "PLAYER_PURCHASE_CARDS") {
      let identity = null; try { identity = sender.deserializeAttachment(); } catch {}
      if (identity?.role !== "player" || !identity.playerId) { sender.send(JSON.stringify({type:"ERROR",message:"Reconnect to the game before purchasing"})); return; }
      const playerId = identity.playerId, player = this.roomState.players[playerId];
      const requested=Array.isArray(data.cards)?[...new Set(data.cards.map(Number).filter(n=>Number.isInteger(n)&&n>=1&&n<=300))]:[];
      const price=Number(this.roomState.cardPrice);
      if(!player||!requested.length){sender.send(JSON.stringify({type:"ERROR",message:"Connect to the game and select at least one card"}));return;}
      if((Array.isArray(this.roomState.calledNumbers)&&this.roomState.calledNumbers.length>0)||Number(this.roomState.autoStartCompletedAt)>0){sender.send(JSON.stringify({type:"ERROR",message:"The game has already started. New players cannot join until the next round."}));return;}
      if(!Number.isFinite(price)||price<=0){sender.send(JSON.stringify({type:"ERROR",message:"The Admin has not set a card price yet"}));return;}
      if(this.roomState.depositConfig?.enabled&&!player.depositApproved){sender.send(JSON.stringify({type:"ERROR",message:"Your deposit must be approved before buying cards"}));return;}
      const already=new Set([...(player.approvedCards||[]),...(player.pendingCards||[])]),cards=requested.filter(n=>!already.has(n));
      if(!cards.length){sender.send(JSON.stringify({type:"ERROR",message:"You already own or requested all selected cards"}));return;}
      const unavailable=cards.filter(n=>{const owner=this.roomState.cards[String(n)];if(!owner)return false;const ownerId=typeof owner==="string"?owner:owner.playerId;return ownerId!==playerId;});
      if(unavailable.length){sender.send(JSON.stringify({type:"ERROR",message:"These cards are unavailable: "+unavailable.join(", ")}));return;}
      const total=price*cards.length;
      if(!this.roomState.depositConfig?.enabled){
        if(!Array.isArray(player.pendingCards))player.pendingCards=[];
        for(const n of cards){player.pendingCards.push(n);this.roomState.cards[String(n)]={playerId,status:"pending",paymentMethod:"cash",pricePerCard:price,createdAt:Date.now()};}
        player.pendingCards=[...new Set(player.pendingCards)].sort((x,y)=>x-y);
        player.selectedCards=[...(player.approvedCards||[])];
        await this.saveState();this.broadcast({type:"ROOM_STATE",data:this.roomState});
        sender.send(JSON.stringify({type:"CARD_REQUEST_RESULT",pendingCards:player.pendingCards,approvedCards:player.approvedCards||[],requested:cards,total,paymentMethod:"cash"}));return;
      }
      const balance=Number(player.walletBalance)||0;
      if(balance<total){sender.send(JSON.stringify({type:"ERROR",message:"Insufficient balance. Need "+total.toFixed(2)+" ETB; available "+balance.toFixed(2)+" ETB."}));return;}
      player.walletBalance=balance-total;player.approvedCards=[...new Set([...(player.approvedCards||[]),...cards])].sort((x,y)=>x-y);
      player.pendingCards=(player.pendingCards||[]).filter(n=>!cards.includes(n));player.selectedCards=[...player.approvedCards];player.selectedCard=player.approvedCards[0]||null;
      if(!Array.isArray(player.cardPurchases))player.cardPurchases=[];
      player.cardPurchases.push({cards,pricePerCard:price,total,currency:"ETB",paymentMethod:"wallet",gameRound:Number(this.roomState.gameRound)||0,createdAt:Date.now()});
      this.roomState.roundSalesTotal=(Number(this.roomState.roundSalesTotal)||0)+total;
      await this.recordOwnerRevenue(total);
      for(const n of cards)this.roomState.cards[String(n)]={playerId,status:"approved",paymentMethod:"wallet"};
      this.markAutoStartFirstPlayerJoin();
      await this.saveState();this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"CARD_PURCHASE_SUCCESS",cards,total,balance:player.walletBalance}));return;
    }
    if (data.type === "ADMIN_REGISTER_MANUAL_PLAYER") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      if((Array.isArray(this.roomState.calledNumbers)&&this.roomState.calledNumbers.length>0)||Number(this.roomState.autoStartCompletedAt)>0){sender.send(JSON.stringify({type:"ERROR",message:"The game has already started. New players cannot join until the next round."}));return;}
      if (this.roomState.depositConfig?.enabled) { sender.send(JSON.stringify({type:"ERROR",message:"Manual paper-card cash registration is available only while Deposit is OFF."})); return; }
      const name=String(data.name||"").trim().slice(0,60),cardNumber=Number(data.cardNumber),key=String(cardNumber);
      if(!name||!Number.isInteger(cardNumber)||cardNumber<1||cardNumber>300){sender.send(JSON.stringify({type:"ERROR",message:"Enter the paper player's name and a card number from 1 to 300."}));return;}
      const price=Number(this.roomState.cardPrice)||0;
      if(!Number.isFinite(price)||price<=0){sender.send(JSON.stringify({type:"ERROR",message:"Set the card price before registering a paper player."}));return;}
      if(this.roomState.cards[key]){sender.send(JSON.stringify({type:"ERROR",message:"Card "+cardNumber+" is already selected, pending, or registered by another player. Choose an available card."}));return;}
      const playerId="paper-"+crypto.randomUUID(),createdAt=Date.now();
      const player={name,manualPaperPlayer:true,phone:null,walletBalance:0,approvedCards:[cardNumber],pendingCards:[],selectedCards:[cardNumber],selectedCard:cardNumber,status:"joined",joinedAt:createdAt,cardPurchases:[{cards:[cardNumber],pricePerCard:price,total:price,currency:"ETB",paymentMethod:"cash",cashConfirmedByAdmin:true,manualPaperPlayer:true,gameRound:Number(this.roomState.gameRound)||0,createdAt}]};
      this.roomState.players[playerId]=player;

      this.roomState.cards[key]={playerId,status:"approved",paymentMethod:"cash",pricePerCard:price,cashConfirmedByAdmin:true,manualPaperPlayer:true,createdAt};
      this.roomState.roundSalesTotal=(Number(this.roomState.roundSalesTotal)||0)+price;
      await this.recordOwnerRevenue(price);await this.saveState();this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"MANUAL_PAPER_PLAYER_REGISTERED",playerId,playerName:name,cardNumber,total:price}));return;
    }
    if (data.type === "ADMIN_ASSIGN_CARD") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      if (this.roomState.depositConfig?.enabled) { sender.send(JSON.stringify({type:"ERROR",message:"Admin card assignment is only available while Deposit is OFF."})); return; }
      const playerId=String(data.playerId||"").slice(0,100),cardNumber=Number(data.cardNumber),player=this.roomState.players[playerId];
      if(!player||!Number.isInteger(cardNumber)||cardNumber<1||cardNumber>300){sender.send(JSON.stringify({type:"ERROR",message:"Choose a valid player and card number from 1 to 300."}));return;}
      const currentOwner=this.roomState.cards[String(cardNumber)];
      const ownerId=currentOwner&&(typeof currentOwner==="string"?currentOwner:currentOwner.playerId);
      if(ownerId&&ownerId!==playerId){sender.send(JSON.stringify({type:"ERROR",message:"This card is already assigned to another player."}));return;}
      player.approvedCards=[...new Set([...(player.approvedCards||[]),cardNumber])].sort((x,y)=>x-y);
      player.selectedCards=[...player.approvedCards];player.selectedCard=player.approvedCards[0]||null;
      player.pendingCards=(player.pendingCards||[]).filter(n=>Number(n)!==cardNumber);
      this.roomState.cards[String(cardNumber)]={playerId,status:"approved",assignedByAdmin:true,createdAt:Date.now()};
      await this.saveState();this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"ADMIN_CARD_ASSIGNED",playerId,cardNumber}));return;
    }
    if (data.type === "ADMIN_SYNC_STATE") {
      let role = null;
      try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const nums = Array.isArray(data.calledNumbers) ? data.calledNumbers.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 75).slice(-75) : [];
      const previousCalledNumbers = Array.isArray(this.roomState.calledNumbers) ? this.roomState.calledNumbers : [];
      const startingNextRound = previousCalledNumbers.length > 0 && nums.length === 0;
      if (startingNextRound) {
        this.roomState.gameRound = (Number(this.roomState.gameRound) || 0) + 1;
        this.roomState.autoStartCompletedAt = 0;
        this.roomState.autoStartStartedAt = 0;
        this.roomState.roundSalesTotal = 0;
        // Card reservations belong to one round only; Release every card
        // and clear each player's round-specific card lists for the next round.
        this.roomState.cards = {};
        for (const player of Object.values(this.roomState.players || {})) {
          player.approvedCards = [];
          player.pendingCards = [];
          player.selectedCards = [];
          player.selectedCard = null;
        }
        this.roomState.claims = {};
      }
      if (!Number.isFinite(Number(this.roomState.gameRound))) this.roomState.gameRound = 0;
      this.roomState.calledNumbers = [...new Set(nums)];
      this.roomState.pattern = typeof data.pattern === "string" ? data.pattern.slice(0, 32) : "";
      this.roomState.patternMode = data.patternMode === "manual" ? "manual" : "auto";
      this.roomState.patternName = typeof data.patternName === "string" ? data.patternName.slice(0, 80) : "";
      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      return;
    }
    if (data.type === "ADMIN_SET_AUTO_START_CONFIG") {
      let role = null;
      try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      this.roomState.autoStartEnabled = data.enabled === true;
      this.roomState.autoStartCompletedAt = 0;
      this.markAutoStartFirstPlayerJoin();

      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"AUTO_START_CONFIG_SAVED",enabled:this.roomState.autoStartEnabled}));
      return;
    }
    if (data.type === "ADMIN_AUTO_START_COMPLETED") {
      let role = null;
      try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      this.roomState.autoStartCompletedAt = Date.now();
      this.roomState.autoStartStartedAt = 0;
      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      return;
    }
    if (data.type === "ADMIN_SET_DEPOSIT_CONFIG") {
      let role = null;
      try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const enabled = data.enabled === true;
      const currency = "ETB";
      const method = ["Telebirr","CBE Birr","E-Birr"].includes(data.method) ? data.method : "Telebirr";
      const account = String(data.account || "").trim().slice(0, 100);
      if (enabled && !account) {
        sender.send(JSON.stringify({type:"ERROR",message:"Enter the payment account before enabling deposits."})); return;
      }
      this.roomState.depositConfig = {enabled,amount:0,currency,method,account};
      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"DEPOSIT_CONFIG_SAVED"}));
      return;
    }
    if (data.type === "DEPOSIT_REQUEST") {
      let identity = null; try { identity = sender.deserializeAttachment(); } catch {}
      if (identity?.role !== "player" || !identity.playerId) { sender.send(JSON.stringify({type:"ERROR",message:"Reconnect to the game before submitting a deposit"})); return; }
      const playerId = identity.playerId;
      const player = this.roomState.players[playerId];
      const config = this.roomState.depositConfig || {enabled:false};
      const reference = String(data.reference || "").trim().slice(0, 100);
      const amount = Number(data.amount);
      if (!player || !config.enabled) { sender.send(JSON.stringify({type:"ERROR",message:"Deposit is not enabled or player is not connected"})); return; }
      if (!Number.isFinite(amount) || amount < 50 || amount > 5000) { sender.send(JSON.stringify({type:"ERROR",message:"Deposit amount must be between 50 and 5,000 ETB."})); return; }
      if (reference.length < 3) { sender.send(JSON.stringify({type:"ERROR",message:"Enter a valid payment reference"})); return; }
      const normalizedReference = reference.toUpperCase();
      const duplicate = Object.values(this.roomState.deposits || {}).some(d => d && String(d.reference || "").trim().toUpperCase() === normalizedReference);
      if (duplicate) { sender.send(JSON.stringify({type:"ERROR",message:"This reference number has already been used. Please enter a different payment reference."})); return; }
      const id = crypto.randomUUID();
      this.roomState.deposits[id] = {id,playerId,playerName:player.name,reference,amount,currency:"ETB",method:config.method,status:"pending",createdAt:Date.now()};
      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"DEPOSIT_REQUEST_RECEIVED",depositId:id}));
      return;
    }
    if (data.type === "ADMIN_REVIEW_DEPOSIT") {
      let role = null;
      try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const id = String(data.depositId || "");
      const deposit = this.roomState.deposits && this.roomState.deposits[id];
      const decision = data.decision === "approved" ? "approved" : data.decision === "rejected" ? "rejected" : "";
      if (!deposit || deposit.status !== "pending" || !decision) { sender.send(JSON.stringify({type:"ERROR",message:"Deposit request is not pending"})); return; }
      deposit.status = decision;
      deposit.reviewedAt = Date.now();
      const player = this.roomState.players[deposit.playerId];
      if (player && decision === "approved") { player.depositApproved = true; player.walletBalance = (Number(player.walletBalance)||0) + Number(deposit.amount||0); deposit.creditedToWallet = true; }
      if (player && decision === "rejected") player.depositApproved = false;
      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      return;
    }
    if (data.type === "ADMIN_APPROVE_CARD" || data.type === "ADMIN_REJECT_CARD") {
      let role = null;
      try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const playerId = String(data.playerId || "").slice(0, 100);
      const cardNumber = Number(data.cardNumber);
      const player = this.roomState.players[playerId];
      const owner = this.roomState.cards[String(cardNumber)];
      if (data.type === "ADMIN_APPROVE_CARD" && this.roomState.depositConfig?.enabled && !player?.depositApproved) {
        sender.send(JSON.stringify({type:"ERROR",message:"Approve the player's deposit before approving cards"})); return;
      }
      if (!player || !Number.isInteger(cardNumber) || !Array.isArray(player.pendingCards) || !player.pendingCards.includes(cardNumber) || !owner || owner.playerId !== playerId || owner.status !== "pending") {
        sender.send(JSON.stringify({type:"ERROR",message:"This card request is no longer pending"})); return;
      }
      player.pendingCards = player.pendingCards.filter(n => n !== cardNumber);
      if (data.type === "ADMIN_APPROVE_CARD") {
        player.approvedCards = [...new Set([...(player.approvedCards || []), cardNumber])].sort((a,b)=>a-b);
        owner.status = "approved";
        if(!this.roomState.depositConfig?.enabled && owner.paymentMethod==="cash"){
          const cashPrice=Number(owner.pricePerCard)||Number(this.roomState.cardPrice)||0;
          if(cashPrice<=0){sender.send(JSON.stringify({type:"ERROR",message:"Card price is missing; cash approval was not saved."}));return;}
          if(!Array.isArray(player.cardPurchases))player.cardPurchases=[];
          player.cardPurchases.push({cards:[cardNumber],pricePerCard:cashPrice,total:cashPrice,currency:"ETB",paymentMethod:"cash",cashConfirmedByAdmin:true,gameRound:Number(this.roomState.gameRound)||0,createdAt:Date.now()});
          this.roomState.roundSalesTotal=(Number(this.roomState.roundSalesTotal)||0)+cashPrice;
          await this.recordOwnerRevenue(cashPrice);
          owner.cashConfirmedByAdmin=true;
        }
      } else {
        this.roomState.cards[String(cardNumber)] = null;
      }
      player.selectedCards = [...(player.approvedCards || [])];
      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      return;
    }
    if (data.type === "BINGO_CLAIM") {
      let identity = null; try { identity = sender.deserializeAttachment(); } catch {}
      if (identity?.role !== "player" || !identity.playerId) { sender.send(JSON.stringify({type:"ERROR",message:"Reconnect to the game before claiming Bingo"})); return; }
      const playerId = identity.playerId;
      const cardNumber = Number(data.cardNumber);
      const player = this.roomState.players[playerId];
      if (!player || !Array.isArray(player.approvedCards) || !player.approvedCards.includes(cardNumber)) {
        sender.send(JSON.stringify({type:"ERROR",message:"This card has not been approved by the Admin"})); return;
      }
      const cardValues = Array.isArray(data.cardValues) && data.cardValues.length === 25 && data.cardValues.every(v => v === "FREE" || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 75)) ? data.cardValues : null;
      if (!this.roomState.claims) this.roomState.claims = {};
      const claimId = crypto.randomUUID();
      const claimNumbers=Array.isArray(this.roomState.calledNumbers)?[...this.roomState.calledNumbers]:[];
      this.roomState.claims[claimId] = {claimId,playerId,playerName:player.name,cardNumber,cardValues,calledNumbers:claimNumbers,pattern:this.roomState.pattern,patternName:this.roomState.patternName,gameRound:Number(this.roomState.gameRound)||0,status:"pending",claimedAt:Date.now()};
      await this.saveState();
      this.broadcast({type:"BINGO_CLAIM",claimId,playerId,playerName:player.name,cardNumber,cardValues,calledNumbers:this.roomState.calledNumbers,patternName:this.roomState.patternName,pattern:this.roomState.pattern,patternMode:this.roomState.patternMode,gameRound:Number(this.roomState.gameRound)||0,claimedAt:Date.now()});
      sender.send(JSON.stringify({type:"BINGO_CLAIM_RECEIVED",cardNumber,claimId}));
      return;
    }
    if (data.type === "ADMIN_REVIEW_BINGO_CLAIM") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const claimId = String(data.claimId || "");
      const verdict = String(data.verdict || "");
      if (!claimId || !["rejected","passed"].includes(verdict)) {
        sender.send(JSON.stringify({type:"ERROR",message:"Invalid Bingo claim review."})); return;
      }
      const claim = this.roomState.claims && this.roomState.claims[claimId];
      if (!claim || claim.status !== "pending") {
        sender.send(JSON.stringify({type:"ERROR",message:"This Bingo claim is no longer pending."})); return;
      }
      claim.status = verdict;
      claim.reviewedAt = Date.now();
      await this.saveState();
      this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"BINGO_CLAIM_REVIEWED",claimId,verdict}));
      return;
    }
    if (data.type === "ADMIN_ADD_MANUAL_PAPER_WINNER") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      if (this.roomState.depositConfig?.enabled) { sender.send(JSON.stringify({type:"ERROR",message:"Manual paper winners are handled only while Deposit is OFF."})); return; }
      const playerId=String(data.playerId||""),cardNumber=Number(data.cardNumber),player=this.roomState.players[playerId];
      if(!player||player.manualPaperPlayer!==true||!Number.isInteger(cardNumber)||!(player.approvedCards||[]).includes(cardNumber)){sender.send(JSON.stringify({type:"ERROR",message:"Choose a registered paper player and one of their approved cards."}));return;}
      const duplicate=Object.values(this.roomState.claims||{}).some(c=>c&&c.status==="pending"&&Number(c.gameRound||0)===Number(this.roomState.gameRound||0)&&c.playerId===playerId&&Number(c.cardNumber)===cardNumber);
      if(duplicate){sender.send(JSON.stringify({type:"ERROR",message:"This paper card is already submitted as a pending winner."}));return;}
      if(!this.roomState.claims)this.roomState.claims={};
      const claimId=crypto.randomUUID(),calledNumbers=Array.isArray(this.roomState.calledNumbers)?[...this.roomState.calledNumbers]:[];
      this.roomState.claims[claimId]={claimId,playerId,playerName:player.name,cardNumber,cardValues:null,calledNumbers,pattern:this.roomState.pattern||"",patternName:this.roomState.patternName||"",gameRound:Number(this.roomState.gameRound)||0,status:"pending",manualAdminVerified:true,claimedAt:Date.now()};
      await this.saveState();this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"MANUAL_PAPER_WINNER_ADDED",claimId,playerId,playerName:player.name,cardNumber}));return;
    }
    if (data.type === "ADMIN_CONFIRM_WINNER_GROUP") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const firstId=String(data.claimId||""),first=this.roomState.claims&&this.roomState.claims[firstId];
      if(!first||first.status!=="pending"){sender.send(JSON.stringify({type:"ERROR",message:"The winner group is no longer pending."}));return;}
      const sameGroup=Object.values(this.roomState.claims||{}).filter(c=>c&&c.status==="pending"&&Number(c.gameRound||0)===Number(first.gameRound||0)&&String(c.pattern||"")===String(first.pattern||"")&&JSON.stringify(c.calledNumbers||[])===JSON.stringify(first.calledNumbers||[]));
      const winnerIds=[...new Set(sameGroup.map(c=>c.playerId))];
      if(!winnerIds.length){sender.send(JSON.stringify({type:"ERROR",message:"No pending winners were found."}));return;}
      const pool=Number(this.roomState.roundSalesTotal)||0,totalPrize=pool*0.8;
      if(!Number.isFinite(totalPrize)||totalPrize<=0){sender.send(JSON.stringify({type:"ERROR",message:"There are no confirmed card sales in this round to calculate the 80% prize pool."}));return;}
      const share=totalPrize/winnerIds.length,depositOn=!!this.roomState.depositConfig?.enabled;
      for(const winnerId of winnerIds){if(!this.roomState.players[winnerId]){sender.send(JSON.stringify({type:"ERROR",message:"A winner is no longer in this game. No prizes were paid."}));return;}}
      const settledAt=Date.now();
      if(depositOn)for(const winnerId of winnerIds){const player=this.roomState.players[winnerId];player.walletBalance=(Number(player.walletBalance)||0)+share;}
      for(const claim of sameGroup){claim.status="confirmed";claim.prizeAmount=share;claim.prizePool=totalPrize;claim.winnerCount=winnerIds.length;claim.currency="ETB";claim.paymentMethod=depositOn?"wallet":"cash";claim.paidInCash=!depositOn;claim.paidAt=settledAt;claim.confirmedAt=settledAt;}
      if(!Array.isArray(this.roomState.winnerHistory))this.roomState.winnerHistory=[];
      this.roomState.winnerHistory.push({gameRound:Number(first.gameRound)||0,pattern:first.patternName||first.pattern||"",calledNumbers:first.calledNumbers||[],winnerIds,winnerNames:winnerIds.map(id=>this.roomState.players[id]?.name||"Player"),salesTotal:pool,prizePool:totalPrize,sharePerWinner:share,paymentMethod:depositOn?"wallet":"cash",paidInCash:!depositOn,paidAt:settledAt,settledAt});
      this.roomState.winnerDisplay={gameRound:Number(first.gameRound)||0,winnerIds,winnerNames:winnerIds.map(id=>this.roomState.players[id]?.name||"Player"),pattern:first.patternName||first.pattern||"",prizePool:totalPrize,sharePerWinner:share,currency:"ETB",confirmedAt:settledAt,expiresAt:settledAt+7000};
      this.roomState.winnerRoundPending=true;
      await this.saveState();await this.ctx.storage.setAlarm(settledAt+7000);this.broadcast({type:"ROOM_STATE",data:this.roomState});
      sender.send(JSON.stringify({type:"ROUND_WINNERS_SETTLED",winnerCount:winnerIds.length,prizePool:totalPrize,sharePerWinner:share,paymentMethod:depositOn?"wallet":"cash",gameRound:Number(first.gameRound)||0,displaySeconds:7}));
      return;
    }
    if (data.type === "ADMIN_CONFIRM_WINNER") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const claimId = String(data.claimId || ""), claim = this.roomState.claims && this.roomState.claims[claimId], amount = Number(data.amount);
      if (!claim || claim.status !== "pending" || !Number.isFinite(amount) || amount <= 0) { sender.send(JSON.stringify({type:"ERROR",message:"Pending claim or valid prize amount not found"})); return; }
      const player = this.roomState.players[claim.playerId];
      if (!player) { sender.send(JSON.stringify({type:"ERROR",message:"Winner is no longer in this game"})); return; }
      const cashPayment=!this.roomState.depositConfig?.enabled;
      if(!cashPayment)player.walletBalance = (Number(player.walletBalance)||0) + amount;
      claim.status = "confirmed"; claim.prizeAmount = amount; claim.currency = String(data.currency||"ETB").slice(0,8); claim.paymentMethod=cashPayment?"cash":"wallet";claim.paidInCash=cashPayment;claim.paidAt=Date.now();claim.confirmedAt = Date.now();
      await this.saveState(); this.broadcast({type:"ROOM_STATE",data:this.roomState}); return;
    }
    if (data.type === "PLAYER_WITHDRAWAL_REQUEST") {
      let identity = null; try { identity = sender.deserializeAttachment(); } catch {}
      if (identity?.role !== "player" || !identity.playerId) { sender.send(JSON.stringify({type:"ERROR",message:"Reconnect to the game before requesting a withdrawal"})); return; }
      const playerId = identity.playerId, player = this.roomState.players[playerId], amount = Number(data.amount);
      const method = ["Telebirr","CBE Birr","E-Birr"].includes(data.method) ? data.method : "";
      const account = String(data.account||"").trim().slice(0,100);
      if (!player || !Number.isFinite(amount) || amount < 100 || amount > 50000 || !method || account.length < 3) { sender.send(JSON.stringify({type:"ERROR",message:"Withdrawal amount must be between 100 and 50,000 ETB. Enter a valid payment method and account number."})); return; }
      const balance = Number(player.walletBalance)||0;
      if (amount > balance) { sender.send(JSON.stringify({type:"ERROR",message:"Insufficient balance. Your available balance is "+balance.toFixed(2)+" ETB."})); return; }
      if (!this.roomState.withdrawals) this.roomState.withdrawals = {};
      const id = crypto.randomUUID(); player.walletBalance = balance - amount;
      this.roomState.withdrawals[id] = {id,playerId,playerName:player.name,amount,currency:String(data.currency||"ETB").slice(0,8),method,account,status:"pending",createdAt:Date.now()};
      await this.saveState(); this.broadcast({type:"ROOM_STATE",data:this.roomState}); sender.send(JSON.stringify({type:"WITHDRAWAL_REQUEST_RECEIVED",withdrawalId:id})); return;
    }
    if (data.type === "ADMIN_REVIEW_WITHDRAWAL") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const id = String(data.withdrawalId||""), item = this.roomState.withdrawals && this.roomState.withdrawals[id];
      const decision = data.decision === "approved" ? "approved" : data.decision === "rejected" ? "rejected" : "";
      if (!item || item.status !== "pending" || !decision) { sender.send(JSON.stringify({type:"ERROR",message:"Withdrawal request is not pending"})); return; }
      item.status = decision; item.reviewedAt = Date.now();
      if (decision === "rejected") { const player = this.roomState.players[item.playerId]; if (player) player.walletBalance = (Number(player.walletBalance)||0) + item.amount; }
      await this.saveState(); this.broadcast({type:"ROOM_STATE",data:this.roomState}); return;
    }
    if (data.type === "ADMIN_MARK_WITHDRAWAL_PAID") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required"})); return; }
      const item = this.roomState.withdrawals && this.roomState.withdrawals[String(data.withdrawalId||"")];
      if (!item || item.status !== "approved") { sender.send(JSON.stringify({type:"ERROR",message:"Only approved withdrawals can be marked paid"})); return; }
      item.status = "paid"; item.paidAt = Date.now(); await this.saveState(); this.broadcast({type:"ROOM_STATE",data:this.roomState}); return;
    }

    if (data.type === "PLAYER_REGISTER") {
      let currentIdentity = null; try { currentIdentity = sender.deserializeAttachment(); } catch {}
      if (currentIdentity?.role === "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin connections cannot register player accounts."})); return; }
      const phone = normalizePhone(data.phone), password = String(data.password || ""), name = String(data.name || "").trim().slice(0,60) || normalizePhone(data.phone);
      const playerId = String(data.playerId || "").slice(0,100), playerToken = String(data.playerToken || "");
      if (!phone || password.length < 8 || password.length > 128 || !playerId || playerToken.length < 32) {
        sender.send(JSON.stringify({type:"ERROR",message:"Enter a valid phone number and password (8 to 128 characters)."})); return;
      }
      const accountKey = "playerAccount:" + phone;
      const legacyPhone = "251" + phone.slice(1);
      if (await this.ctx.storage.get(accountKey) || await this.ctx.storage.get("playerAccount:" + legacyPhone)) { sender.send(JSON.stringify({type:"ERROR",message:"This phone number is already registered in this game. Please log in."})); return; }
      const tokenKey = "playerToken:" + playerId, savedToken = await this.ctx.storage.get(tokenKey);
      if ((savedToken && savedToken !== playerToken) || (!savedToken && this.roomState.players[playerId])) {
        sender.send(JSON.stringify({type:"ERROR",message:"This existing player profile cannot be linked from this device. Contact the Admin."})); return;
      }
      const salt = randomHex(16), passwordHash = await hashPassword(password, salt);
      if (!savedToken) await this.ctx.storage.put(tokenKey, playerToken);
      const previous = this.roomState.players[playerId] || {};
      this.roomState.players[playerId] = {...previous,name,walletBalance:Number(previous.walletBalance)||0,approvedCards:Array.isArray(previous.approvedCards)?previous.approvedCards:[],pendingCards:Array.isArray(previous.pendingCards)?previous.pendingCards:[],selectedCards:Array.isArray(previous.approvedCards)?previous.approvedCards:[],selectedCard:(previous.approvedCards||[])[0]||null,status:"joined",joinedAt:previous.joinedAt||Date.now()};
      await this.ctx.storage.put(accountKey,{phone,playerId,salt,passwordHash,iterations:PASSWORD_ITERATIONS,mustChangePassword:false,createdAt:Date.now()});

      await this.saveState();
      try { sender.serializeAttachment({role:"player",playerId,phone}); } catch {}
      sender.send(JSON.stringify({type:"PLAYER_AUTH_OK",playerId,phone,mustChangePassword:false,approvedCards:this.roomState.players[playerId].approvedCards}));
      this.broadcast({type:"ROOM_STATE",data:this.roomState}); return;
    }
    if (data.type === "PLAYER_RESUME") {
      const phone=normalizePhone(data.phone),playerId=String(data.playerId||"").slice(0,100),playerToken=String(data.playerToken||"");
      if(!phone||!playerId||playerToken.length<32){sender.send(JSON.stringify({type:"ERROR",message:"Saved player session is invalid. Please log in again."}));return;}
      const account=await this.ctx.storage.get("playerAccount:"+phone)||await this.ctx.storage.get("playerAccount:251"+phone.slice(1));
      const savedToken=await this.ctx.storage.get("playerToken:"+playerId);
      const player=this.roomState.players[playerId];
      if(!account||account.playerId!==playerId||savedToken!==playerToken||!player){sender.send(JSON.stringify({type:"ERROR",message:"Saved player session is no longer valid. Please log in again."}));return;}
      try{sender.serializeAttachment({role:"player",playerId,phone});}catch{}
      player.status="joined";player.lastLoginAt=Date.now();await this.saveState();
      sender.send(JSON.stringify({type:"PLAYER_AUTH_OK",playerId,phone,playerToken:savedToken,mustChangePassword:!!account.mustChangePassword,approvedCards:player.approvedCards||[]}));
      this.broadcast({type:"ROOM_STATE",data:this.roomState});return;
    }
    if (data.type === "PLAYER_LOGIN") {
      const phone = normalizePhone(data.phone), password = String(data.password || "");
      if (!phone || !password) { sender.send(JSON.stringify({type:"ERROR",message:"Enter your phone number and password."})); return; }
      const failKey = "playerLoginFail:" + phone;
      const failures = await this.ctx.storage.get(failKey) || {count:0,lockedUntil:0};
      if (Number(failures.lockedUntil) > Date.now()) { sender.send(JSON.stringify({type:"ERROR",message:"Too many login attempts. Try again later."})); return; }
      const key = "playerAccount:" + phone;
      const legacyKey = "playerAccount:251" + phone.slice(1);
      const account = await this.ctx.storage.get(key) || await this.ctx.storage.get(legacyKey);
      if (!account) { sender.send(JSON.stringify({type:"ERROR",message:"Phone number or password is incorrect."})); return; }
      const attemptHash = await hashPassword(password, account.salt, account.iterations);
      if (attemptHash !== account.passwordHash) {
        failures.count = (Number(failures.count)||0) + 1;
        if (failures.count >= 6) { failures.count = 0; failures.lockedUntil = Date.now() + 15*60*1000; }
        await this.ctx.storage.put(failKey,failures);
        sender.send(JSON.stringify({type:"ERROR",message:"Phone number or password is incorrect."})); return;
      }
      await this.ctx.storage.delete(failKey);
      const player = this.roomState.players[account.playerId];
      if (!player) { sender.send(JSON.stringify({type:"ERROR",message:"Player account data was not found. Contact the Admin."})); return; }
      const playerToken = await this.ctx.storage.get("playerToken:" + account.playerId);
      try { sender.serializeAttachment({role:"player",playerId:account.playerId,phone}); } catch {}
      player.status = "joined"; player.lastLoginAt = Date.now(); await this.saveState();
      sender.send(JSON.stringify({type:"PLAYER_AUTH_OK",playerId:account.playerId,phone,playerToken:playerToken||"",mustChangePassword:!!account.mustChangePassword,approvedCards:player.approvedCards||[]}));
      this.broadcast({type:"ROOM_STATE",data:this.roomState}); return;
    }
    if (data.type === "PLAYER_CHANGE_PASSWORD") {
      let identity = null; try { identity = sender.deserializeAttachment(); } catch {}
      if (identity?.role !== "player" || !identity.phone) { sender.send(JSON.stringify({type:"ERROR",message:"Log in before changing your password."})); return; }
      const password = String(data.newPassword || "");
      if (password.length < 8 || password.length > 128) { sender.send(JSON.stringify({type:"ERROR",message:"New password must be at least 8 characters."})); return; }
      const key = "playerAccount:" + identity.phone, account = await this.ctx.storage.get(key);
      if (!account || account.playerId !== identity.playerId) { sender.send(JSON.stringify({type:"ERROR",message:"Player account not found."})); return; }
      const salt = randomHex(16), passwordHash = await hashPassword(password, salt);
      account.salt = salt; account.passwordHash = passwordHash; account.iterations = PASSWORD_ITERATIONS; account.mustChangePassword = false; account.passwordChangedAt = Date.now();
      await this.ctx.storage.put(key,account);
      sender.send(JSON.stringify({type:"PLAYER_PASSWORD_CHANGED"})); return;
    }
    if (data.type === "ADMIN_RESET_PLAYER_PASSWORD") {
      let role = null; try { role = sender.deserializeAttachment()?.role; } catch {}
      if (role !== "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin authorization required."})); return; }
      const phone = normalizePhone(data.phone), temporaryPassword = String(data.temporaryPassword || "");
      if (!phone || temporaryPassword.length < 8 || temporaryPassword.length > 128) { sender.send(JSON.stringify({type:"ERROR",message:"Enter a valid player phone number and temporary password (at least 8 characters)."})); return; }
      const key = "playerAccount:" + phone;
      const legacyKey = "playerAccount:251" + phone.slice(1);
      const account = await this.ctx.storage.get(key) || await this.ctx.storage.get(legacyKey);
      if (!account) { sender.send(JSON.stringify({type:"ERROR",message:"No registered player found with that phone number in this game."})); return; }
      const salt = randomHex(16); account.salt = salt; account.passwordHash = await hashPassword(temporaryPassword,salt); account.iterations = PASSWORD_ITERATIONS; account.mustChangePassword = true; account.passwordResetAt = Date.now();
      await this.ctx.storage.put(key,account);
      sender.send(JSON.stringify({type:"PLAYER_PASSWORD_RESET",phone})); return;
    }
    if (data.type === "JOIN_PLAYER") {
      sender.send(JSON.stringify({type:"ERROR",message:"Please register or log in with your phone number and password."})); return;
      /* legacy device-token join disabled; account login is required. */

      let currentIdentity = null; try { currentIdentity = sender.deserializeAttachment(); } catch {}
      if (currentIdentity?.role === "admin") { sender.send(JSON.stringify({type:"ERROR",message:"Admin connections cannot join as players"})); return; }
      const playerId = String(data.playerId || "").slice(0, 100);
      const playerToken = String(data.playerToken || "");
      const name = String(data.name || "").trim().slice(0, 60);
      const rawCards = Array.isArray(data.cards) ? data.cards : [data.card];
      const cards = [...new Set(rawCards.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 300))].slice(0, 300);
      if (!playerId || !name || playerToken.length < 32) {
        sender.send(JSON.stringify({ type: "ERROR", message: "Valid player identity and name are required. Please refresh the player page." })); return;
      }
      const tokenKey = "playerToken:" + playerId;
      const savedToken = await this.ctx.storage.get(tokenKey);
      if (savedToken && savedToken !== playerToken) {
        sender.send(JSON.stringify({ type: "ERROR", message: "Player identity verification failed. Use the original device or contact the Admin." })); return;
      }
      if (!savedToken) await this.ctx.storage.put(tokenKey, playerToken);
      const previous = this.roomState.players[playerId] || {};
      if (!this.roomState.deposits) this.roomState.deposits = {};
      if (!this.roomState.depositConfig) this.roomState.depositConfig = {enabled:false,amount:0,currency:"ETB",method:"Telebirr",account:""};
      if (!this.roomState.claims) this.roomState.claims = {};
      if (!this.roomState.withdrawals) this.roomState.withdrawals = {};
      const approvedCards = Array.isArray(previous.approvedCards) ? previous.approvedCards : [];
      const pendingCards = Array.isArray(previous.pendingCards) ? previous.pendingCards : [];
      this.roomState.players[playerId] = { ...previous, name, walletBalance: Number(previous.walletBalance)||0, approvedCards, pendingCards, selectedCards: approvedCards, selectedCard: approvedCards[0] || null, status: "joined", joinedAt: previous.joinedAt || Date.now() };
      await this.saveState();
      try { sender.serializeAttachment({role:"player",playerId}); } catch {}
      sender.send(JSON.stringify({type:"PLAYER_JOINED",approvedCards}));
      this.broadcast({ type: "ROOM_STATE", data: this.roomState });
      return;
    }
    sender.send(JSON.stringify({ type: "ERROR", message: "Unknown message type" }));
  }

  async recordOwnerRevenue(amount) {
    const value=Number(amount)||0;
    if(value<=0||!this.roomState.gameId)return;
    if(!Array.isArray(this.roomState.ownerRevenueEvents))this.roomState.ownerRevenueEvents=[];
    const event={eventId:randomHex(16),gameId:this.roomState.gameId,amount:value,currency:"ETB",createdAt:Date.now()};
    this.roomState.ownerRevenueEvents.push(event);
    const pending=[...this.roomState.ownerRevenueEvents];
    for(const item of pending){
      try{
        const id=this.env.OWNER_REGISTRY.idFromName("global");
        const response=await this.env.OWNER_REGISTRY.get(id).fetch("https://registry/record-sale",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(item)});
        if(response.ok)this.roomState.ownerRevenueEvents=this.roomState.ownerRevenueEvents.filter(x=>x.eventId!==item.eventId);
      }catch{}
    }
  }
  getAutoStartWalletCardCount() {
    const round = Number(this.roomState.gameRound) || 0;
    return Object.values(this.roomState.players || {}).reduce((total, player) => {
      if (!Array.isArray(player.cardPurchases)) return total;
      return total + player.cardPurchases.reduce((count, purchase) => {
        if (!purchase || purchase.paymentMethod !== "wallet" ||
            Number(purchase.gameRound) !== round ||
            !Array.isArray(purchase.cards)) return count;
        return count + purchase.cards.length;
      }, 0);
    }, 0);
  }
  markAutoStartFirstPlayerJoin() {
    const cardCount = this.getAutoStartWalletCardCount();
    if (!this.roomState.autoStartEnabled || Number(this.roomState.autoStartCompletedAt)) { this.roomState.autoStartStartedAt = 0; return; }
    if (cardCount <= 1) { this.roomState.autoStartStartedAt = 0; return; }
    if (!Number(this.roomState.autoStartStartedAt)) this.roomState.autoStartStartedAt = Date.now();
  }
  async saveState() { this.roomState.updatedAt = Date.now(); await this.ctx.storage.put("roomState", this.roomState); }
  broadcast(data) {
    const message = JSON.stringify(data);
    for (const socket of this.ctx.getWebSockets()) { try { socket.send(message); } catch {} }
  }
  async alarm() {
    await this.ready;
    if (!this.roomState.winnerRoundPending) return;
    this.roomState.gameRound=(Number(this.roomState.gameRound)||0)+1;
    this.roomState.autoStartCompletedAt=0;this.roomState.autoStartStartedAt=0;
    this.roomState.calledNumbers=[];this.roomState.roundSalesTotal=0;this.roomState.cards={};
    this.roomState.winnerRoundPending=false;this.roomState.winnerDisplay=null;this.roomState.claims={};
    for(const player of Object.values(this.roomState.players||{})){player.approvedCards=[];player.pendingCards=[];player.selectedCards=[];player.selectedCard=null;}
    await this.saveState();this.broadcast({type:"ROOM_STATE",data:this.roomState});
  }
  webSocketClose() {}
  webSocketError() {}
}

export class OwnerRegistry {
  constructor(ctx,env) { this.ctx=ctx; this.env=env; this.ready=this.ctx.blockConcurrencyWhile(async()=>{this.games=await this.ctx.storage.get("games")||{};this.admins=await this.ctx.storage.get("admins")||{};this.adminFailures=await this.ctx.storage.get("adminFailures")||{};}); }
  async fetch(request) {
    await this.ready;
    const url=new URL(request.url);
    if(url.pathname==="/admin-list" && request.method==="GET"){
      const admins=Object.values(this.admins).map(a=>({phone:a.phone,gameId:a.gameId,active:!!a.active,createdAt:a.createdAt,updatedAt:a.updatedAt,lastLoginAt:a.lastLoginAt||0}));
      return new Response(JSON.stringify({admins}),{headers:{"Content-Type":"application/json"}});
    }
    if(url.pathname==="/record-sale" && request.method==="POST"){
      let body={};try{body=await request.json()}catch{}
      const gameId=String(body.gameId||""),eventId=String(body.eventId||"");
      const amount=Number(body.amount),createdAt=Number(body.createdAt)||Date.now(),currency=String(body.currency||"ETB").slice(0,8);
      const admin=Object.values(this.admins).find(a=>a.gameId===gameId);
      if(!admin||!eventId||!Number.isFinite(amount)||amount<=0)return new Response(JSON.stringify({error:"Invalid sale record or Admin not found."}),{status:400});
      if(!this.financeEvents)this.financeEvents=await this.ctx.storage.get("financeEvents")||{};
      if(this.financeEvents[eventId])return new Response(JSON.stringify({ok:true,duplicate:true}));
      this.financeEvents[eventId]={eventId,gameId,adminPhone:admin.phone,amount,currency,createdAt,month:new Date(createdAt).toISOString().slice(0,7)};
      await this.ctx.storage.put("financeEvents",this.financeEvents);
      return new Response(JSON.stringify({ok:true}));
    }
    if(url.pathname==="/finance" && request.method==="GET"){
      if(!this.financeEvents)this.financeEvents=await this.ctx.storage.get("financeEvents")||{};
      const month=String(url.searchParams.get("month")||new Date().toISOString().slice(0,7));
      const rows=Object.values(this.financeEvents).filter(e=>e.month===month);
      const byAdmin={};
      for(const e of rows){
        const key=e.adminPhone+"|"+e.gameId;
        if(!byAdmin[key])byAdmin[key]={adminPhone:e.adminPhone,gameId:e.gameId,sales:0,currency:e.currency,transactions:0};
        byAdmin[key].sales+=Number(e.amount)||0;byAdmin[key].transactions++;
      }
      const admins=Object.values(byAdmin).map(a=>({...a,adminIncome:a.sales*0.20,ownerShare:a.sales*0.04,adminNet:a.sales*0.16}));
      const totals=admins.reduce((t,a)=>({sales:t.sales+a.sales,adminIncome:t.adminIncome+a.adminIncome,ownerShare:t.ownerShare+a.ownerShare,adminNet:t.adminNet+a.adminNet}),{sales:0,adminIncome:0,ownerShare:0,adminNet:0});
      return new Response(JSON.stringify({month,admins,totals,transactionCount:rows.length}),{headers:{"Content-Type":"application/json"}});
    }
    if(url.pathname==="/admin-create" && request.method==="POST"){
      let body={};try{body=await request.json()}catch{}
      const phone=String(body.phone||""),gameId=String(body.gameId||"");
      if(!phone||!gameId||!body.salt||!body.passwordHash)return new Response(JSON.stringify({error:"Invalid Admin account."}),{status:400});
      if(this.admins[phone])return new Response(JSON.stringify({error:"An Admin account with this phone number already exists."}),{status:409});
      this.admins[phone]={phone,gameId,salt:body.salt,passwordHash:body.passwordHash,iterations:body.iterations||PASSWORD_ITERATIONS,active:true,authVersion:0,createdAt:body.createdAt||Date.now()};
      await this.ctx.storage.put("admins",this.admins);
      return new Response(JSON.stringify({ok:true,message:"Admin account created."}),{headers:{"Content-Type":"application/json"}});
    }
    if(url.pathname==="/admin-rate" && request.method==="GET"){
      const failure=this.adminFailures[String(url.searchParams.get("phone")||"")]||{count:0,lockedUntil:0};
      return new Response(JSON.stringify({locked:Number(failure.lockedUntil)>Date.now()}),{headers:{"Content-Type":"application/json"}});
    }
    if(url.pathname==="/admin-failed" && request.method==="POST"){
      let body={};try{body=await request.json()}catch{}
      const phone=String(body.phone||""),failure=this.adminFailures[phone]||{count:0,lockedUntil:0};
      failure.count=(Number(failure.count)||0)+1;
      if(failure.count>=6){failure.count=0;failure.lockedUntil=(Number(body.failedAt)||Date.now())+15*60*1000;}
      this.adminFailures[phone]=failure;await this.ctx.storage.put("adminFailures",this.adminFailures);
      return new Response(JSON.stringify({ok:true}),{headers:{"Content-Type":"application/json"}});
    }
    if(url.pathname==="/admin-active" && request.method==="GET"){
      const account=this.admins[String(url.searchParams.get("phone")||"")];
      const active=!!(account&&account.gameId===String(url.searchParams.get("gameId")||"")&&account.active);
      return new Response(JSON.stringify({active,authVersion:Number(account?.authVersion)||0}),{headers:{"Content-Type":"application/json"}});
    }
    if(url.pathname==="/admin-touch" && request.method==="POST"){
      let body={};try{body=await request.json()}catch{}
      const account=this.admins[String(body.phone||"")];
      if(account&&account.gameId===String(body.gameId||"")){account.lastLoginAt=Number(body.lastLoginAt)||Date.now();await this.ctx.storage.put("admins",this.admins);}
      delete this.adminFailures[String(body.phone||"")];await this.ctx.storage.put("adminFailures",this.adminFailures);
      return new Response(JSON.stringify({ok:true}),{headers:{"Content-Type":"application/json"}});
    }
    if(url.pathname==="/admin-get" && request.method==="POST"){
      let body={};try{body=await request.json()}catch{}
      const account=this.admins[String(body.phone||"")];
      if(!account||(body.gameId&&account.gameId!==String(body.gameId)))return new Response(JSON.stringify({error:"Admin account not found."}),{status:404});
      return new Response(JSON.stringify(account),{headers:{"Content-Type":"application/json"}});
    }
    if(url.pathname==="/admin-update" && request.method==="POST"){
      let body={};try{body=await request.json()}catch{}
      const account=this.admins[String(body.phone||"")];
      if(!account||account.gameId!==String(body.gameId||""))return new Response(JSON.stringify({error:"Admin account not found."}),{status:404});
      if(body.action==="enable")account.active=true;
      else if(body.action==="disable"){account.active=false;account.authVersion=(Number(account.authVersion)||0)+1;}
      else if(body.action==="reset-password"&&body.salt&&body.passwordHash){account.salt=body.salt;account.passwordHash=body.passwordHash;account.iterations=body.iterations||PASSWORD_ITERATIONS;account.authVersion=(Number(account.authVersion)||0)+1;}
      else return new Response(JSON.stringify({error:"Invalid Admin action."}),{status:400});
      account.updatedAt=body.updatedAt||Date.now();await this.ctx.storage.put("admins",this.admins);
      return new Response(JSON.stringify({ok:true,message:"Admin account updated."}),{headers:{"Content-Type":"application/json"}});
    }
    if (url.pathname==="/register" && request.method==="POST") {
      let body={}; try {body=await request.json();} catch {}
      const gameId=String(body.gameId||"").trim().slice(0,80);
      if (!/^[A-Za-z0-9_-]{3,80}$/.test(gameId)) return new Response(JSON.stringify({error:"Invalid Game ID"}),{status:400});
      const previous=this.games[gameId]||{};
      this.games[gameId]={gameId,firstSeen:previous.firstSeen||Date.now(),lastSeen:Date.now()};
      await this.ctx.storage.put("games",this.games);
      return new Response(JSON.stringify({ok:true}));
    }
    if (url.pathname==="/list" && request.method==="GET") {
      const games=Object.values(this.games).sort((a,b)=>b.lastSeen-a.lastSeen);
      return new Response(JSON.stringify({games}),{headers:{"Content-Type":"application/json"}});
    }
    return new Response("Not found",{status:404});
  }
}
