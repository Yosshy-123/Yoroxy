var $scramjetController;(()=>{var e={403(e,t,r){let o=r(887),{MAX_LENGTH:s,MAX_SAFE_INTEGER:i}=r(549),{safeRe:n,t:a}=r(431),c=r(948),{compareIdentifiers:l}=r(628);class h{constructor(e,t){if(t=c(t),e instanceof h)if(!!t.loose===e.loose&&!!t.includePrerelease===e.includePrerelease)return e;else e=e.version;else if("string"!=typeof e)throw TypeError(`Invalid version. Must be a string. Got type "${typeof e}".`);if(e.length>s)throw TypeError(`version is longer than ${s} characters`);o("SemVer",e,t),this.options=t,this.loose=!!t.loose,this.includePrerelease=!!t.includePrerelease;const r=e.trim().match(t.loose?n[a.LOOSE]:n[a.FULL]);if(!r)throw TypeError(`Invalid Version: ${e}`);if(this.raw=e,this.major=+r[1],this.minor=+r[2],this.patch=+r[3],this.major>i||this.major<0)throw TypeError("Invalid major version");if(this.minor>i||this.minor<0)throw TypeError("Invalid minor version");if(this.patch>i||this.patch<0)throw TypeError("Invalid patch version");r[4]?this.prerelease=r[4].split(".").map(e=>{if(/^[0-9]+$/.test(e)){let t=+e;if(t>=0&&t<i)return t}return e}):this.prerelease=[],this.build=r[5]?r[5].split("."):[],this.format()}format(){return this.version=`${this.major}.${this.minor}.${this.patch}`,this.prerelease.length&&(this.version+=`-${this.prerelease.join(".")}`),this.version}toString(){return this.version}compare(e){if(o("SemVer.compare",this.version,this.options,e),!(e instanceof h)){if("string"==typeof e&&e===this.version)return 0;e=new h(e,this.options)}return e.version===this.version?0:this.compareMain(e)||this.comparePre(e)}compareMain(e){return(e instanceof h||(e=new h(e,this.options)),this.major<e.major)?-1:this.major>e.major?1:this.minor<e.minor?-1:this.minor>e.minor?1:this.patch<e.patch?-1:+(this.patch>e.patch)}comparePre(e){if(e instanceof h||(e=new h(e,this.options)),this.prerelease.length&&!e.prerelease.length)return -1;if(!this.prerelease.length&&e.prerelease.length)return 1;if(!this.prerelease.length&&!e.prerelease.length)return 0;let t=0;do{let r=this.prerelease[t],s=e.prerelease[t];if(o("prerelease compare",t,r,s),void 0===r&&void 0===s)return 0;if(void 0===s)return 1;if(void 0===r)return -1;else if(r===s)continue;else return l(r,s)}while(++t)}compareBuild(e){e instanceof h||(e=new h(e,this.options));let t=0;do{let r=this.build[t],s=e.build[t];if(o("build compare",t,r,s),void 0===r&&void 0===s)return 0;if(void 0===s)return 1;if(void 0===r)return -1;else if(r===s)continue;else return l(r,s)}while(++t)}inc(e,t,r){if(e.startsWith("pre")){if(!t&&!1===r)throw Error("invalid increment argument: identifier is empty");if(t){let e=`-${t}`.match(this.options.loose?n[a.PRERELEASELOOSE]:n[a.PRERELEASE]);if(!e||e[1]!==t)throw Error(`invalid identifier: ${t}`)}}switch(e){case"premajor":this.prerelease.length=0,this.patch=0,this.minor=0,this.major++,this.inc("pre",t,r);break;case"preminor":this.prerelease.length=0,this.patch=0,this.minor++,this.inc("pre",t,r);break;case"prepatch":this.prerelease.length=0,this.inc("patch",t,r),this.inc("pre",t,r);break;case"prerelease":0===this.prerelease.length&&this.inc("patch",t,r),this.inc("pre",t,r);break;case"release":if(0===this.prerelease.length)throw Error(`version ${this.raw} is not a prerelease`);this.prerelease.length=0;break;case"major":(0!==this.minor||0!==this.patch||0===this.prerelease.length)&&this.major++,this.minor=0,this.patch=0,this.prerelease=[];break;case"minor":(0!==this.patch||0===this.prerelease.length)&&this.minor++,this.patch=0,this.prerelease=[];break;case"patch":0===this.prerelease.length&&this.patch++,this.prerelease=[];break;case"pre":{let e=+!!Number(r);if(0===this.prerelease.length)this.prerelease=[e];else{let o=this.prerelease.length;for(;--o>=0;)"number"==typeof this.prerelease[o]&&(this.prerelease[o]++,o=-2);if(-1===o){if(t===this.prerelease.join(".")&&!1===r)throw Error("invalid increment argument: identifier already exists");this.prerelease.push(e)}}if(t){let o=[t,e];!1===r&&(o=[t]),0===l(this.prerelease[0],t)?isNaN(this.prerelease[1])&&(this.prerelease=o):this.prerelease=o}break}default:throw Error(`invalid increment argument: ${e}`)}return this.raw=this.format(),this.build.length&&(this.raw+=`+${this.build.join(".")}`),this}}e.exports=h},425(e,t,r){let o=r(403);e.exports=(e,t,r=!1)=>{if(e instanceof o)return e;try{return new o(e,t)}catch(e){if(!r)return null;throw e}}},549(e){e.exports={MAX_LENGTH:256,MAX_SAFE_COMPONENT_LENGTH:16,MAX_SAFE_BUILD_LENGTH:250,MAX_SAFE_INTEGER:Number.MAX_SAFE_INTEGER||0x1fffffffffffff,RELEASE_TYPES:["major","premajor","minor","preminor","patch","prepatch","prerelease"],SEMVER_SPEC_VERSION:"2.0.0",FLAG_INCLUDE_PRERELEASE:1,FLAG_LOOSE:2}},887(e){e.exports="object"==typeof process&&process.env&&process.env.NODE_DEBUG&&/\bsemver\b/i.test(process.env.NODE_DEBUG)?(...e)=>console.error("SEMVER",...e):()=>{}},628(e){let t=/^[0-9]+$/,r=(e,r)=>{if("number"==typeof e&&"number"==typeof r)return e===r?0:e<r?-1:1;let o=t.test(e),s=t.test(r);return o&&s&&(e*=1,r*=1),e===r?0:o&&!s?-1:s&&!o?1:e<r?-1:1};e.exports={compareIdentifiers:r,rcompareIdentifiers:(e,t)=>r(t,e)}},948(e){let t=Object.freeze({loose:!0}),r=Object.freeze({});e.exports=e=>e?"object"!=typeof e?t:e:r},431(e,t,r){let{MAX_SAFE_COMPONENT_LENGTH:o,MAX_SAFE_BUILD_LENGTH:s,MAX_LENGTH:i}=r(549),n=r(887),a=(t=e.exports={}).re=[],c=t.safeRe=[],l=t.src=[],h=t.safeSrc=[],d=t.t={},p=0,E="[a-zA-Z0-9-]",f=[["\\s",1],["\\d",i],[E,s]],u=(e,t,r)=>{let o=(e=>{for(let[t,r]of f)e=e.split(`${t}*`).join(`${t}{0,${r}}`).split(`${t}+`).join(`${t}{1,${r}}`);return e})(t),s=p++;n(e,s,t),d[e]=s,l[s]=t,h[s]=o,a[s]=new RegExp(t,r?"g":void 0),c[s]=new RegExp(o,r?"g":void 0)};u("NUMERICIDENTIFIER","0|[1-9]\\d*"),u("NUMERICIDENTIFIERLOOSE","\\d+"),u("NONNUMERICIDENTIFIER",`\\d*[a-zA-Z-]${E}*`),u("MAINVERSION",`(${l[d.NUMERICIDENTIFIER]})\\.(${l[d.NUMERICIDENTIFIER]})\\.(${l[d.NUMERICIDENTIFIER]})`),u("MAINVERSIONLOOSE",`(${l[d.NUMERICIDENTIFIERLOOSE]})\\.(${l[d.NUMERICIDENTIFIERLOOSE]})\\.(${l[d.NUMERICIDENTIFIERLOOSE]})`),u("PRERELEASEIDENTIFIER",`(?:${l[d.NONNUMERICIDENTIFIER]}|${l[d.NUMERICIDENTIFIER]})`),u("PRERELEASEIDENTIFIERLOOSE",`(?:${l[d.NONNUMERICIDENTIFIER]}|${l[d.NUMERICIDENTIFIERLOOSE]})`),u("PRERELEASE",`(?:-(${l[d.PRERELEASEIDENTIFIER]}(?:\\.${l[d.PRERELEASEIDENTIFIER]})*))`),u("PRERELEASELOOSE",`(?:-?(${l[d.PRERELEASEIDENTIFIERLOOSE]}(?:\\.${l[d.PRERELEASEIDENTIFIERLOOSE]})*))`),u("BUILDIDENTIFIER",`${E}+`),u("BUILD",`(?:\\+(${l[d.BUILDIDENTIFIER]}(?:\\.${l[d.BUILDIDENTIFIER]})*))`),u("FULLPLAIN",`v?${l[d.MAINVERSION]}${l[d.PRERELEASE]}?${l[d.BUILD]}?`),u("FULL",`^${l[d.FULLPLAIN]}$`),u("LOOSEPLAIN",`[v=\\s]*${l[d.MAINVERSIONLOOSE]}${l[d.PRERELEASELOOSE]}?${l[d.BUILD]}?`),u("LOOSE",`^${l[d.LOOSEPLAIN]}$`),u("GTLT","((?:<|>)?=?)"),u("XRANGEIDENTIFIERLOOSE",`${l[d.NUMERICIDENTIFIERLOOSE]}|x|X|\\*`),u("XRANGEIDENTIFIER",`${l[d.NUMERICIDENTIFIER]}|x|X|\\*`),u("XRANGEPLAIN",`[v=\\s]*(${l[d.XRANGEIDENTIFIER]})(?:\\.(${l[d.XRANGEIDENTIFIER]})(?:\\.(${l[d.XRANGEIDENTIFIER]})(?:${l[d.PRERELEASE]})?${l[d.BUILD]}?)?)?`),u("XRANGEPLAINLOOSE",`[v=\\s]*(${l[d.XRANGEIDENTIFIERLOOSE]})(?:\\.(${l[d.XRANGEIDENTIFIERLOOSE]})(?:\\.(${l[d.XRANGEIDENTIFIERLOOSE]})(?:${l[d.PRERELEASELOOSE]})?${l[d.BUILD]}?)?)?`),u("XRANGE",`^${l[d.GTLT]}\\s*${l[d.XRANGEPLAIN]}$`),u("XRANGELOOSE",`^${l[d.GTLT]}\\s*${l[d.XRANGEPLAINLOOSE]}$`),u("COERCEPLAIN",`(^|[^\\d])(\\d{1,${o}})(?:\\.(\\d{1,${o}}))?(?:\\.(\\d{1,${o}}))?`),u("COERCE",`${l[d.COERCEPLAIN]}(?:$|[^\\d])`),u("COERCEFULL",l[d.COERCEPLAIN]+`(?:${l[d.PRERELEASE]})?`+`(?:${l[d.BUILD]})?`+"(?:$|[^\\d])"),u("COERCERTL",l[d.COERCE],!0),u("COERCERTLFULL",l[d.COERCEFULL],!0),u("LONETILDE","(?:~>?)"),u("TILDETRIM",`(\\s*)${l[d.LONETILDE]}\\s+`,!0),t.tildeTrimReplace="$1~",u("TILDE",`^${l[d.LONETILDE]}${l[d.XRANGEPLAIN]}$`),u("TILDELOOSE",`^${l[d.LONETILDE]}${l[d.XRANGEPLAINLOOSE]}$`),u("LONECARET","(?:\\^)"),u("CARETTRIM",`(\\s*)${l[d.LONECARET]}\\s+`,!0),t.caretTrimReplace="$1^",u("CARET",`^${l[d.LONECARET]}${l[d.XRANGEPLAIN]}$`),u("CARETLOOSE",`^${l[d.LONECARET]}${l[d.XRANGEPLAINLOOSE]}$`),u("COMPARATORLOOSE",`^${l[d.GTLT]}\\s*(${l[d.LOOSEPLAIN]})$|^$`),u("COMPARATOR",`^${l[d.GTLT]}\\s*(${l[d.FULLPLAIN]})$|^$`),u("COMPARATORTRIM",`(\\s*)${l[d.GTLT]}\\s*(${l[d.LOOSEPLAIN]}|${l[d.XRANGEPLAIN]})`,!0),t.comparatorTrimReplace="$1$2$3",u("HYPHENRANGE",`^\\s*(${l[d.XRANGEPLAIN]})\\s+-\\s+(${l[d.XRANGEPLAIN]})\\s*$`),u("HYPHENRANGELOOSE",`^\\s*(${l[d.XRANGEPLAINLOOSE]})\\s+-\\s+(${l[d.XRANGEPLAINLOOSE]})\\s*$`),u("STAR","(<|>)?=?\\s*\\*"),u("GTE0","^\\s*>=\\s*0\\.0\\.0\\s*$"),u("GTE0PRE","^\\s*>=\\s*0\\.0\\.0-0\\s*$")},286(e,t,r){r.d(t,{I:()=>o});let o=Symbol.for("controller frame handle")},355(e,t,r){r.d(t,{O:()=>a,T:()=>n});var o=r(423),s=r(425),i=r.n(s);let n={version:"0.1.0",build:"2b2adc6",date:"2026-11-21T03:49:58.249Z"};function a(){if(void 0===o.Tc)throw Error("@mercuryworkshop/scramjet is not loaded. Load scramjet before the controller.");!function(e,t,r){let o,s;if(o=i()(t),s=i()(r),!o||!s||(o.prerelease.length>0||s.prerelease.length>0?0!==o.compare(s):o.major!==s.major||o.minor!==s.minor)){let o;throw Error(`${e} version mismatch: this build expects ${!(o=i()(t))?t:o.prerelease.length>0?o.version:`${o.major}.${o.minor}.x`}, but the loaded runtime is ${r}`)}}("@mercuryworkshop/scramjet","2.1.0",o.Tc.version)}},805(e,t,r){r.d(t,{C:()=>o});class o{methods;id;sendRaw;counter=0;promiseCallbacks=new Map;constructor(e,t,r){this.methods=e,this.id=t,this.sendRaw=r}recieve(e){if(null==e||"object"!=typeof e)return;let t=e[this.id];if(null==t||"object"!=typeof t)return;let r=t.$type;if("response"===r){let e=t.$token,r=t.$data,o=t.$error,s=this.promiseCallbacks.get(e);if(!s)return;this.promiseCallbacks.delete(e),void 0!==o?s.reject(Error(o)):s.resolve(r)}else if("request"===r){let e=t.$method,r=t.$args;this.methods[e](r).then(e=>{this.sendRaw({[this.id]:{$type:"response",$token:t.$token,$data:e?.[0]}},e?.[1])}).catch(e=>{console.error(e),this.sendRaw({[this.id]:{$type:"response",$token:t.$token,$error:e?.toString()||"Unknown error"}},[])})}}call(e,t,r=[]){let o=this.counter++;return new Promise((s,i)=>{this.promiseCallbacks.set(o,{resolve:s,reject:i}),this.sendRaw({[this.id]:{$type:"request",$method:e,$args:t,$token:o}},r)})}}},986(e){let t=Object.getPrototypeOf({});function r(){return function(e){return"object"==typeof e&&null!==e&&!(e instanceof RegExp)&&!(e instanceof Date)}}function o(e){function o(e){return"constructor"!==e&&"prototype"!==e&&"__proto__"!==e}let s=Object.prototype.propertyIsEnumerable,i=e?.symbols?function(e){let t=Object.keys(e),r=Object.getOwnPropertySymbols(e);for(let o=0,i=r.length;o<i;++o)s.call(e,r[o])&&t.push(r[o]);return t}:Object.keys,n="function"==typeof e?.cloneProtoObject?e.cloneProtoObject:void 0,a="function"==typeof e?.isMergeableObject?e.isMergeableObject:r(),c=e?.onlyDefinedProperties===!0,l=e&&"function"==typeof e.mergeArray?e.mergeArray({clone:h,deepmerge:d,getKeys:i,isMergeableObject:a}):function(e,t){let r=e.length,o=t.length,s=0,i=Array(r+o);for(;s<r;++s)i[s]=h(e[s]);for(s=0;s<o;++s)i[s+r]=h(t[s]);return i};function h(e){return a(e)?Array.isArray(e)?function(e){let t=0,r=e.length,o=Array(r);for(;t<r;++t)o[t]=h(e[t]);return o}(e):function(e){let r,s,a,c={};if(n&&Object.getPrototypeOf(e)!==t)return n(e);let l=i(e);for(r=0,s=l.length;r<s;++r)o(a=l[r])&&(c[a]=h(e[a]));return c}(e):e}function d(e,r){if(c&&void 0===r)return h(e);let s=Array.isArray(r),p=Array.isArray(e);return"object"!=typeof r||null===r?r:a(e)?s&&p?l(e,r):s!==p?h(r):function(e,r){let s,l,p,E={},f=i(e),u=i(r);for(s=0,l=f.length;s<l;++s)o(p=f[s])&&-1===u.indexOf(p)&&(E[p]=h(e[p]));for(s=0,l=u.length;s<l;++s)if(o(p=u[s]))if(p in e)-1!==f.indexOf(p)&&(n&&a(r[p])&&Object.getPrototypeOf(r[p])!==t?E[p]=n(r[p]):E[p]=d(e[p],r[p]));else{if(c&&void 0===r[p])continue;E[p]=h(r[p])}return E}(e,r):h(r)}return e?.all?function(){let e;switch(arguments.length){case 0:return{};case 1:return h(arguments[0]);case 2:return d(arguments[0],arguments[1])}for(let t=0,r=arguments.length;t<r;++t)e=d(e,arguments[t]);return e}:d}e.exports=o,e.exports.default=o,e.exports.deepmerge=o,Object.defineProperty(e.exports,"isMergeableObject",{get:r})},235(e,t,r){r.d(t,{Sr:()=>s}),WebSocket.CLOSED,WebSocket.CONNECTING,WebSocket.OPEN,EventTarget;let o=[101,204,205,304];class s extends Response{url;rawHeaders;redirected=!1;static fromTransferrableResponse(e,t){let r=new s(o.includes(e.status)?void 0:e.body,{headers:new Headers(e.headers),status:e.status,statusText:e.statusText});return r.url=t,r.redirected=e.status>=300&&e.status<400&&void 0!==e.headers.location,r.rawHeaders=e.headers,r}static fromNativeResponse(e){let t=new s(o.includes(e.status)?void 0:e.body,{headers:e.headers,status:e.status,statusText:e.statusText});return t.url=e.url,t.rawHeaders=[...e.headers],t.redirected=e.redirected,t}}},423(e,t,r){r.d(t,{Cx:()=>p,Oy:()=>J,Tc:()=>Q,cP:()=>o,ht:()=>V,k_:()=>i,mK:()=>l,sb:()=>f,uh:()=>d,yO:()=>yoroxySiteOfOrigin});let{CookieJar:o,IncrementalHtmlRewriter:s,Plugin:i,SCRAMJETCLIENT:n,SCRAMJETCLIENTNAME:a,ScramjetClient:c,ScramjetFetchHandler:l,ScramjetFetchTrackedClient:h,ScramjetHeaders:d,Tap:p,createLocationProxy:E,defaultConfig:f,defaultConfigDev:u,flagEnabled:m,getOwnPropertyDescriptorHandler:R,getRewriter:I,getScriptBlockTypeString:y,htmlRules:g,isArchiveMimeType:$,isAudioOrVideoMimeType:O,isFontMimeType:L,isHtmlMimeType:N,isImageMimeType:S,isInlineDisplayableMimeType:w,isJavascriptMimeType:A,isJavascriptMimeTypeEssenceMatch:C,isModuleScriptType:v,isScriptType:b,isScriptableMimeType:T,isXmlMimeType:j,isZipBasedMimeType:k,isdedicated:P,isshared:x,issw:D,iswindow:U,isworker:M,parseMimeType:F,rewriteBlob:G,rewriteCss:_,rewriteHtml:X,rewriteJs:W,rewriteJsInner:B,rewriteSrcset:H,rewriteUrl:J,rewriteWorkers:q,setWasm:V,unrewriteBlob:z,unrewriteCss:K,unrewriteHtml:Y,unrewriteUrl:Z,versionInfo:Q,yoroxySiteOfOrigin}=globalThis.$scramjet}},t={};function r(o){var s=t[o];if(void 0!==s)return s.exports;var i=t[o]={exports:{}};return e[o](i,i.exports,r),i.exports}r.n=e=>{var t=e&&e.__esModule?()=>e.default:()=>e;return r.d(t,{a:t}),t},r.d=(e,t)=>{for(var o in t)r.o(t,o)&&!r.o(e,o)&&Object.defineProperty(e,o,{enumerable:!0,get:t[o]})},r.o=(e,t)=>Object.prototype.hasOwnProperty.call(e,t),r.r=e=>{"undefined"!=typeof Symbol&&Symbol.toStringTag&&Object.defineProperty(e,Symbol.toStringTag,{value:"Module"}),Object.defineProperty(e,"__esModule",{value:!0})};var o={};(()=>{r.r(o),r.d(o,{Controller:()=>O,Frame:()=>L,ManagedPlugin:()=>h,config:()=>c,versionInfo:()=>a.T});var e=r(805),t=r(235),s=r(986),i=r(423),n=r(286),a=r(355);let c={prefix:"/~/sj/",scramjetPath:"/scramjet/scramjet.js",injectPath:"/controller/controller.inject.js",wasmPath:"/scramjet/scramjet.wasm",virtualWasmPath:"scramjet.wasm.js",codec:{encode:e=>e?encodeURIComponent(e):e,decode:e=>e?decodeURIComponent(e):e}},l={flags:{...i.sb.flags,allowFailedIntercepts:!0},maskedfiles:["inject.js","scramjet.wasm.js"]};class h extends i.k_{frame=null;dependencies=[];constructor(e,t){super(e),this.dependencies=t}install(e){this.frame=e}}let yoroxyLegacyCookiesDeleted=!1;function yoroxyDeleteLegacyCookies(){if(yoroxyLegacyCookiesDeleted)return;yoroxyLegacyCookiesDeleted=!0;try{indexedDB.deleteDatabase("__scramjet_controller")}catch(e){}}function g(){return Math.random().toString(36).substring(2,10)}let $=(0,s.deepmerge)();class O{init;id;config;scramjetConfig;prefix;cookieJar=new i.cP;frames=[];yoroxyWorkerTransportToken=(()=>{let a=new Uint8Array(16);crypto.getRandomValues(a);return[...a].map(b=>b.toString(16).padStart(2,"0")).join("")})(); /* Yoroxy patch: the worker WebSocket relay token, minted per shell window, see vendor/scramjet/UPSTREAM.md */yoroxySiteOfOrigin=i.yO; /* Yoroxy patch: the shell judges a document's site through the controller, so the Public Suffix List data stands in scramjet.js alone; see vendor/scramjet/UPSTREAM.md */serviceWorkerController;guardServiceWorkerRevive=!0;ready;readyResolve;isReady=!1;rpc;port=null;transport;wasmAlreadyFetched=!1;wasmPayload=null;onTabChannelMessage=e=>{this.rpc.recieve(e.data)};async loadScramjetWasm(){if(this.wasmAlreadyFetched)return;let e=await fetch(this.config.wasmPath),t=await e.arrayBuffer();(0,i.ht)(t);try{let e=new Uint8Array(t),r="";for(let s=0;s<e.length;s+=32768)r+=String.fromCharCode.apply(null,e.subarray(s,s+32768));this.wasmPayload=`self.WASM = '${btoa(r)}';`}catch{}/* Yoroxy patch: the virtual wasm payload is built from the bytes this load already fetched, in the prewarm, instead of fetching and encoding them inside the first navigation; a failed encode leaves wasmPayload null and the request handler builds it on demand as before, see vendor/scramjet/UPSTREAM.md */this.wasmAlreadyFetched=!0}methods={ready:async()=>{this.readyResolve(),setTimeout(()=>{this.guardServiceWorkerRevive=!1},5e3)},request:async e=>{let t=new URL(e.rawUrl).pathname,r=this.frames.find(e=>t.startsWith(e.prefix));if(!r)throw Error("No frame found for request");try{if(await this.loadSavedCookies(),t===r.prefix+this.config.virtualWasmPath.split("?")[0] /* Yoroxy patch: the virtual wasm path carries the module content hash as its query, see vendor/scramjet/UPSTREAM.md */){if(!this.wasmPayload){let e=await fetch(this.config.wasmPath),t=await e.arrayBuffer(),r=(()=>{const e=new Uint8Array(t);let r="";for(let s=0;s<e.length;s+=32768)r+=String.fromCharCode.apply(null,e.subarray(s,s+32768));return btoa(r)})();/* Yoroxy patch: chunked wasm base64 encode, see vendor/scramjet/UPSTREAM.md */this.wasmPayload=`self.WASM = '${r}';`}return[{body:this.wasmPayload,status:200,statusText:"OK",headers:[["Content-Type","application/javascript"],["Cache-Control","public, max-age=31536000, immutable"]] /* Yoroxy patch: immutable under its hashed URL, see vendor/scramjet/UPSTREAM.md */},[]]}let o=i.uh.fromRawHeaders(e.initialHeaders),s=await r.fetchHandler.handleFetch({initialHeaders:o,rawClientUrl:e.rawClientUrl?new URL(e.rawClientUrl):void 0,rawUrl:new URL(e.rawUrl),rawReferrer:e.rawReferrer,rawDestination:e.destination,method:e.method,mode:e.mode,credentials:e.credentials,referrer:e.referrer,body:e.body,cache:e.cache,clientId:e.clientId});return[{body:s.body,status:s.status,statusText:s.statusText,headers:s.headers.toRawHeaders()},s.body instanceof ReadableStream||s.body instanceof ArrayBuffer?[s.body]:[]]}catch(o){let t={setResponse:void 0,suppressError:!1};if(await i.Cx.dispatch(r.hooks.error.request,{rawrequest:e,error:o},t),t.suppressError||console.error("Error in controller request handler:",o),t.setResponse)return[t.setResponse,[]];throw o}},initRemoteTransport:async t=>{let r=new e.C({request:async({remote:e,method:t,body:r,headers:o})=>{let s=await this.transport.request(new URL(e),t,r,o,void 0);return[s,[s.body]]},sendSetCookie:async({cookies:e,options:t})=>{await this.loadSavedCookies(!0),t?.clear&&this.cookieJar.clear(),t?.deleteHost&&this.yoroxyDeleteHostCookies(t.deleteHost),this.applyCookieSyncEntries(e),await this.persistCookies(),await this.propagateCookieSync(e,t)},connect:async({url:e,protocols:t,requestHeaders:r,port:o})=>{let s,i=new Promise(e=>s=e),[n,a]=this.transport.connect(new URL(e),t,r,(e,t)=>{s({result:"success",protocol:e,extensions:t})},e=>{o.postMessage({type:"data",data:e},e instanceof ArrayBuffer?[e]:[])},(e,t,r)=>{o.postMessage({type:"close",code:e,reason:t,wasClean:r})},e=>{s({result:"failure",error:e})});return o.onmessageerror=e=>{console.error("Transport port messageerror (this should never happen!)",e)},o.onmessage=({data:e})=>{"data"===e.type?n(e.data):"close"===e.type&&a(e.code,e.reason)},[await i,[]]}},"transport",(e,r)=>t.postMessage(e,r));t.onmessageerror=e=>{console.error("Transport port messageerror (this should never happen!)",e)},t.onmessage=e=>{r.recieve(e.data)},r.call("ready",void 0,[])}};constructor(t){this.init=t,(0,a.O)(),this.id=g(),this.config=$(c,t.config||{}),this.scramjetConfig=$(l,i.sb),this.scramjetConfig=$(this.scramjetConfig,t.scramjetConfig||{}),this.prefix=this.config.prefix+this.id+"/",this.serviceWorkerController=t.serviceworker,this.ready=Promise.all([new Promise(e=>{this.readyResolve=e}),this.loadScramjetWasm(),this.loadSavedCookies(!0)]).then(()=>void 0),this.rpc=new e.C(this.methods,"tabchannel-"+this.id,(e,t)=>{if(!this.port)throw Error("Port not found");this.port.postMessage(e,t)}),this.transport=t.transport,this.setupMessagePort(),navigator.serviceWorker.addEventListener("message",e=>{if(e.data?.$controller$setCookie&&"object"==typeof e.data.$controller$setCookie){let t=e.data.$controller$setCookie;t.options?.clear&&this.cookieJar.clear(),t.options?.deleteHost&&this.yoroxyDeleteHostCookies(t.options.deleteHost),this.applyCookieSyncEntries(t.cookies),"string"==typeof t.id&&(e.source||this.serviceWorkerController).postMessage({$sw$setCookieDone:{id:t.id}});/* Yoroxy patch: the cookie-sync acknowledgement goes to the worker that sent the sync, which after a worker replacement is not the worker this controller was built with, see vendor/scramjet/UPSTREAM.md */return}if(e.data.$controller$swrevive){let t=e.source||navigator.serviceWorker.controller;if(this.guardServiceWorkerRevive&&(!t||t===this.serviceWorkerController))return;if(t)this.serviceWorkerController=t;this.setupMessagePort()}/* Yoroxy patch: a revive from a replacement worker re-points the controller at that worker before re-registering, guard window or not, see vendor/scramjet/UPSTREAM.md */})}setupMessagePort(){if(this.port){this.port.removeEventListener("message",this.onTabChannelMessage);try{this.port.close()}catch{}this.port=null}let e=new MessageChannel;this.port=e.port1,this.port.addEventListener("message",this.onTabChannelMessage),this.port.start(),this.serviceWorkerController.postMessage({$controller$init:{prefix:this.prefix,id:this.id}},[e.port2])}applyCookieSyncEntries(e){if(Array.isArray(e))for(let t of e)"string"==typeof t?.url&&"string"==typeof t.cookie&&this.cookieJar.setCookies(t.cookie,new URL(t.url))}async propagateCookieSync(e,t={}){this.port&&await this.rpc.call("sendSetCookie",{cookies:e,options:t})}async loadSavedCookies(){yoroxyDeleteLegacyCookies()}async persistCookies(){}yoroxyDeleteHostCookies(e){let t=0,r=JSON.parse(this.cookieJar.dump());for(let n of Object.keys(r)){let o=r[n]&&r[n].domain?String(r[n].domain).replace(/^\./,""):"";o&&(o===e||e.endsWith("."+o))&&(delete r[n],t++)}return t&&this.cookieJar.load(JSON.stringify(r)),t}async deleteCookiesForHost(e){let t=this.yoroxyDeleteHostCookies(e);await this.propagateCookieSync([],{deleteHost:e}).catch(()=>{});return t}async deleteAllCookies(){let t=Object.keys(JSON.parse(this.cookieJar.dump())).length;this.cookieJar.clear();await this.propagateCookieSync([],{clear:!0}).catch(()=>{});return t} /* Yoroxy patch: deletion answers only after the propagation to open pages and other windows settles, and deleteAllCookies clears every site's cookies the same way, see vendor/scramjet/UPSTREAM.md */setTransport(e){for(let t of(this.transport=e,this.frames))t.controller.transport=e,t.fetchHandler.client.transport=e}createFrame(e,t={}){if(!this.ready)throw Error("Controller is not ready! Try awaiting controller.wait()");let r=new L(this,e??=document.createElement("iframe"),t);return this.frames.push(r),r}async wait(){await this.ready}}class L{controller;element;options;id;prefix;fetchHandler;hooks;get context(){return{config:this.controller.scramjetConfig,prefix:new URL(this.prefix,location.href),cookieJar:this.controller.cookieJar,interface:{getInjectScripts:function e(t,r,o,s,i,n){return(a,c,l,h)=>{var d;return[h(t.scramjetPath),h(o.href+t.virtualWasmPath),h(t.injectPath),h("data:text/javascript;charset=utf-8;base64,"+(d=`
					document.querySelectorAll("script[scramjet-injected]").forEach(script => script.remove());
					$scramjetController.load({
						config: ${JSON.stringify(t)},
						sjconfig: ${JSON.stringify(r)},
						prefix: new URL("${o.href}"),
						cookies: ${JSON.stringify(s.dump())},
						yieldGetInjectScripts: ${e.toString()},
						codecEncode: ${i.toString()},
						codecDecode: ${n.toString()},
						initHeaders: ${JSON.stringify(l.headers??[])},
						history: ${JSON.stringify(l.history??[])},
					})
				`,btoa(new TextEncoder().encode(d).reduce((e,t)=>(e.push(String.fromCharCode(t)),e),[]).join(""))))]}}(this.controller.config,this.controller.scramjetConfig,new URL(this.prefix,location.href),this.controller.cookieJar,this.controller.config.codec.encode,this.controller.config.codec.decode),getWorkerInjectScripts:(e,t,r)=>{var o;let s="";return s+=r(this.controller.config.scramjetPath),s+=r(this.prefix+this.controller.config.virtualWasmPath),s+=r("data:text/javascript;charset=utf-8;base64,"+(o=`
					(()=>{
						/* Yoroxy patch: an imported module is answered as a
						 * worker script with this inject ahead of it, and
						 * the inject text names the module's own origin,
						 * so a cross-origin static import stands a second
						 * inject module beside the entry's. The first
						 * inject - the entry's - is the worker's; a later
						 * one stands down instead of decoding a WASM
						 * payload the first already consumed and hooking
						 * the realm a second time under the imported
						 * module's origin. See
						 * vendor/scramjet/UPSTREAM.md. */
						if (self.__yoroxyWorkerInjected) return;
						try {
							Object.defineProperty(self,
								"__yoroxyWorkerInjected", { value: true });
						} catch (err) { self.__yoroxyWorkerInjected = true; }
						const { ScramjetClient, CookieJar, setWasm } = $scramjet;

						/* Yoroxy patch: plain-loop wasm base64 decode, see vendor/scramjet/UPSTREAM.md */
						const yoroxyWasmBinary = atob(self.WASM);
						const yoroxyWasmBytes = new Uint8Array(yoroxyWasmBinary.length);
						for (let i = 0; i < yoroxyWasmBinary.length; i++) yoroxyWasmBytes[i] = yoroxyWasmBinary.charCodeAt(i);
						setWasm(yoroxyWasmBytes);
						delete self.WASM;

						const sjconfig = ${JSON.stringify(this.controller.scramjetConfig)};
						const prefix = new URL("${this.prefix}", location.href);

						/* Yoroxy patch: a worker has no transport of its
						 * own - the page that started it relays its
						 * WebSockets over a MessagePort it transfers
						 * in (scramjet-patch.js), where the page's
						 * hooked WebSocket carries the site's origin
						 * and cookies. Without this the client's
						 * WebSocket hook reads a cookie jar and a
						 * transport the worker context never had and
						 * construction throws. The port message is
						 * intercepted before the site's own handlers
						 * (this script runs first), and a connect
						 * waits in init() until the port arrives. A
						 * shared worker keeps every creator's port as a relay candidate, the latest standing first: when a creating document goes (its pagehide, a port close) the relay reports itself gone, the worker closes the sockets that relay carried and the next connection relays through a creator that is still there. A creating document entering the back/forward cache closes its relay and registers a fresh one when restored, so no candidate stands for a document that is not there.
						 * The port is accepted only with the shell's
						 * transport token, which the page never sees,
						 * so a page posting its own port in the same
						 * shape cannot take the relay over; and
						 * self.close reports over the port first, so
						 * the relayed sockets close with the worker.
						 * See vendor/scramjet/UPSTREAM.md. */
						const yoroxyTransportToken = "${this.controller.yoroxyWorkerTransportToken}";
												const yoroxyTransport = (() => {
							let port = null;
							const ports = [];
							let seq = 0;
							const conns = new Map();
							let resolveReady;
							const readyPromise = new Promise((resolve) => {
								resolveReady = resolve;
							});
							const transport = {
								ready: false,
								init: () => readyPromise,
								connect(url, protocols, headers, onopen, onmessage, onclose, onerror) {
									const id = ++seq;
									const relay = port;
									if (!relay) {
										Promise.resolve().then(() => {
											onerror();
											onclose(1006, "", false);
										});
										return [() => {}, () => {}];
									}
									conns.set(id, { onopen, onmessage, onclose, onerror, relay });
									relay.postMessage({
										type: "connect", id, url: String(url),
										protocols: protocols || [],
									});
									return [
										(data) => {
											relay.postMessage(
												{ type: "send", id, data },
												data instanceof ArrayBuffer ? [data] : []
											);
										},
										(code, reason) => {
											relay.postMessage({ type: "close", id, code, reason });
										},
									];
								},
							};
							function dropPort(gone) {
								const at = ports.indexOf(gone);
								if (at === -1) return;
								ports.splice(at, 1);
								if (port === gone) {
									port = ports.length ? ports[ports.length - 1] : null;
								}
								transport.ready = !!port;
								for (const [id, conn] of [...conns]) {
									if (conn.relay !== gone) continue;
									conns.delete(id);
									conn.onclose(1006, "", false);
								}
							}
							function onPortMessage(ev, from) {
								const m = ev.data;
								if (!m || typeof m !== "object") return;
								if (m.type === "relayGone") {
									dropPort(from);
									return;
								}
								const conn = conns.get(m.id);
								if (!conn) return;
								if (m.type === "open") conn.onopen(m.protocol, m.extensions);
								else if (m.type === "message") conn.onmessage(m.data);
								else if (m.type === "error") conn.onerror();
								else if (m.type === "close") {
									conns.delete(m.id);
									conn.onclose(m.code, m.reason, m.wasClean);
								}
							}
							function acceptPort(next) {
								if (!ports.includes(next)) ports.push(next);
								port = next;
								next.onmessage = (ev) => onPortMessage(ev, next);
								transport.ready = true;
								resolveReady();
							}
							function transportPort(ev) {
								let data = ev.data;
								if (data && typeof data === "object" &&
									data.$scramjet$data &&
									typeof data.$scramjet$data === "object") {
									data = data.$scramjet$data;
								}
								return data &&
									data.__yoroxyWorkerTransport === yoroxyTransportToken &&
									ev.ports && ev.ports[0] ? ev.ports[0] : null;
							}
							self.addEventListener("message", (ev) => {
								const next = transportPort(ev);
								if (!next) return;
								ev.stopImmediatePropagation();
								acceptPort(next);
							});
							self.addEventListener("connect", (ev) => {
								const creator = ev.ports && ev.ports[0];
								if (!creator) return;
								creator.addEventListener("message", (mev) => {
									const next = transportPort(mev);
									if (!next) return;
									mev.stopImmediatePropagation();
									acceptPort(next);
								});
							});
						const nativeClose = self.close;
						self.close = () => {
							for (const candidate of ports) {
								try {
									candidate.postMessage({ type: "shutdown" });
								} catch (err) { /* the relay is gone */ }
							}
							return nativeClose.call(self);
						};
							return transport;
						})();

						const context = {
							config: sjconfig,
							prefix,
							cookieJar: new CookieJar(),
							interface: {
								codecEncode: ${this.controller.config.codec.encode.toString()},
								codecDecode: ${this.controller.config.codec.decode.toString()},
							},
						};

						const client = new ScramjetClient(globalThis, {
							context,
							transport: yoroxyTransport,
						});

						/* Yoroxy patch: a worker a sandbox-opaque document (sandbox without allow-same-origin) started carries that document's storage namespace on its worker address ($so, codec-encoded), and the client is marked with it here, before the hook and the worker's own script, so the worker's storage, channels and locks stand in the document's namespace and its requests carry no cookies, exactly as the document's do. Only the minted namespace form is taken; anything else on the address marks nothing. See vendor/scramjet/UPSTREAM.md. */
						client.__yoroxySandboxOpaque = ${JSON.stringify(e && typeof e.__yoroxySandboxOpaque === "string" && /^null@sandbox@[0-9a-f]+$/.test(e.__yoroxySandboxOpaque) ? e.__yoroxySandboxOpaque : null)};

						/* Yoroxy patch: a dedicated worker a cross-site frame
						 * started carries $tp=1 on its address and is marked
						 * third-party here, before the hook and its own
						 * script, so its requests carry SameSite=None with
						 * Secure only, as a browser sends them from such a
						 * worker. A shared worker carries $tp=2 instead:
						 * its own requests stay first-party and only its
						 * dedicated children are judged third-party, which
						 * the partition mark records. See
						 * vendor/scramjet/UPSTREAM.md. */
						client.__yoroxyCrossSiteEmbedded = ${JSON.stringify(!!(e && e.thirdParty))};
						client.__yoroxyWorkerPartitionThirdParty = ${JSON.stringify(!!(e && e.workerPartitionThirdParty))};

						client.hook();
						/* Yoroxy patch: a worker's own origin is its site's, or "null" for one a sandbox-opaque document started, never the proxy origin the browser holds it on. See vendor/scramjet/UPSTREAM.md. */
						try { Object.defineProperty(self, "origin", { get: () => ${JSON.stringify(e && typeof e.__yoroxySandboxOpaque === "string" && /^null@sandbox@[0-9a-f]+$/.test(e.__yoroxySandboxOpaque) ? "null" : (() => { try { return new URL(e.origin).origin; } catch { return "null"; } })())}, configurable: true }); } catch (err) {}
					})();
					`,btoa(new TextEncoder().encode(o).reduce((e,t)=>(e.push(String.fromCharCode(t)),e),[]).join("")))),s+=r("data:text/javascript;charset=utf-8;base64,"+btoa(`
// Yoroxy worker permission prelude: a dedicated or shared worker
// has no bridge to the shell, so the powerful-feature line the
// page patch holds with a prompt is held here without one.
// permissions.query answers 'prompt' for a gated feature (never
// a grant another site earned for the proxy origin) and
// 'denied' for battery, nfc, the motion sensors, the
// delegation-denied query names and the ceremonies and idle
// detection the page refuses outright, as the page answers
// them; background-fetch, pointer-lock, keyboard-lock and
// clipboard-write stand gated with the rest, so a native
// grant on the proxy origin is not readable through them; the usb/hid/serial/bluetooth device
// lists are empty and their pickers refuse as a cancelled
// picker does, and usb/serial/hid connect and disconnect
// events are held back, as in the page, so a device another
// site was granted is not handed to this worker;
// navigator.mediaDevices is absent, as it is
// in a browser worker, so enumerateDevices is not there to
// call;
// Notification is refused as a denied request is; getBattery
// is refused in the policy-denied form;
// navigator.serviceWorker is the same facade the page patch
// installs - no controller, a register() that rejects, no
// registrations - so a worker cannot list or unregister the
// shell's own worker where a browser exposes the container
// in a worker scope, setAppBadge / clearAppBadge resolve
// without badging the shell, as in the page, and
// navigator.managed and FileSystemObserver stand absent, as
// in the page, so no worker reads the enterprise managed
// configuration for the shared proxy origin or watches
// file-system changes unprompted. Everything else
// in the worker is left as the browser and the Scramjet
// client set it.
(() => {
  'use strict';
  /* An imported module carries this prelude ahead of it as the
   * entry does; it installs once per worker. */
  if (self.__yoroxyWorkerPrelude) return;
  try {
    Object.defineProperty(self, '__yoroxyWorkerPrelude',
      { value: true });
  } catch (err) { self.__yoroxyWorkerPrelude = true; }
  var GATED = {
    'camera': 1, 'microphone': 1, 'display-capture': 1,
    'geolocation': 1, 'clipboard-read': 1, 'payment': 1,
    'payment-handler': 1, 'notifications': 1, 'push': 1,
    'credential-management': 1, 'midi': 1, 'usb': 1, 'serial': 1,
    'hid': 1, 'bluetooth': 1,
    'device-motion': 1, 'device-orientation': 1,
    'window-management': 1, 'local-fonts': 1,
    'storage-access': 1, 'screen-wake-lock': 1,
    'xr-spatial-tracking': 1, 'encrypted-media': 1,
    'speaker-selection': 1, 'persistent-storage': 1,
    'file-system-access': 1,
    'gamepad': 1, 'otp-credentials': 1,
    'device-enumeration': 1,
    'background-sync': 1, 'periodic-background-sync': 1,
    'top-level-storage-access': 1, 'background-fetch': 1,
    'pointer-lock': 1, 'keyboard-lock': 1,
    'clipboard-write': 1
  };
  var DENIED = {
    'battery': 1, 'nfc': 1, 'ambient-light-sensor': 1,
    'accelerometer': 1, 'gyroscope': 1, 'magnetometer': 1,
    'captured-surface-control': 1, 'local-network': 1,
    'local-network-access': 1, 'loopback-network': 1,
    'web-app-installation': 1, 'idle-detection': 1,
    'publickey-credentials-get': 1,
    'publickey-credentials-create': 1,
    'identity-credentials-get': 1
  };
  function install(obj, key, fn) {
    if (!obj || typeof obj[key] !== 'function') return;
    var native = obj[key];
    try {
      Object.defineProperty(fn, 'name',
        { value: native.name, configurable: true });
      Object.defineProperty(fn, 'length',
        { value: native.length, configurable: true });
    } catch (err) { /* the shape is cosmetic */ }
    try {
      obj[key] = fn;
      if (obj[key] === fn) return;
    } catch (err) { /* fall through to defineProperty */ }
    try {
      Object.defineProperty(obj, key,
        { value: fn, writable: true, configurable: true });
    } catch (err) { /* this API stays as it was */ }
  }
  function each(fn) {
    try { fn(); } catch (err) { /* one API must not take the rest */ }
  }
  function deniedError(name, message) {
    try {
      return new DOMException(message, name);
    } catch (err) {
      var e = new Error(message);
      e.name = name;
      return e;
    }
  }
  function eventFacade(proto) {
    var facade = new EventTarget();
    var intermediate = Object.create(proto || EventTarget.prototype);
    try {
      Object.setPrototypeOf(facade, intermediate);
    } catch (err) { /* a plain EventTarget still carries events */ }
    return { facade: facade, intermediate: intermediate };
  }
  function defineHandler(parts, key, type) {
    var handler = null;
    var registered = false;
    function trampoline(ev) {
      if (handler) handler.call(parts.facade, ev);
    }
    Object.defineProperty(parts.intermediate, key, {
      get: function () { return handler; },
      set: function (value) {
        handler = typeof value === 'function' ? value : null;
        if (handler && !registered) {
          EventTarget.prototype.addEventListener.call(
            parts.facade, type, trampoline);
          registered = true;
        } else if (!handler && registered) {
          EventTarget.prototype.removeEventListener.call(
            parts.facade, type, trampoline);
          registered = false;
        }
      },
      enumerable: true,
      configurable: true
    });
  }
  function workerNavigatorProtos() {
    var protos = [Object.getPrototypeOf(navigator)];
    if (typeof WorkerNavigator === 'function' &&
        protos.indexOf(WorkerNavigator.prototype) === -1) {
      protos.push(WorkerNavigator.prototype);
    }
    return protos;
  }
  each(function () {
    var protos = [Navigator.prototype,
      Object.getPrototypeOf(navigator)];
    protos.forEach(function (proto) {
      install(proto, 'getBattery', function () {
        if (!(this instanceof Navigator)) {
          return Promise.reject(new TypeError('Illegal invocation'));
        }
        return Promise.reject(deniedError('NotAllowedError',
          'The request to use battery was denied.'));
      });
    });
  });
  each(function () {
    var proto = Permissions.prototype;
    var nativeQuery = proto.query;
    install(proto, 'query', function (descriptor) {
      if (!(this instanceof Permissions)) {
        return Promise.reject(new TypeError('Illegal invocation'));
      }
      var name;
      try {
        name = descriptor && typeof descriptor === 'object'
          ? String(descriptor.name) : undefined;
      } catch (err) {
        name = undefined;
      }
      if (!GATED[name] && !DENIED[name]) {
        return nativeQuery.call(this, descriptor);
      }
      var parts = eventFacade(
        typeof PermissionStatus === 'function'
          ? PermissionStatus.prototype : null);
      Object.defineProperties(parts.facade, {
        name: { value: name, enumerable: true },
        state: {
          value: DENIED[name] ? 'denied' : 'prompt',
          enumerable: true
        }
      });
      defineHandler(parts, 'onchange', 'change');
      return Promise.resolve(parts.facade);
    });
  });
  [['USB', 'getDevices'], ['Serial', 'getPorts'],
   ['HID', 'getDevices'], ['Bluetooth', 'getDevices']
  ].forEach(function (pair) {
    each(function () {
      var ctor = self[pair[0]];
      if (ctor) {
        install(ctor.prototype, pair[1], function () {
          if (!(this instanceof ctor)) {
            return Promise.reject(new TypeError('Illegal invocation'));
          }
          return Promise.resolve([]);
        });
      }
    });
  });
  [['USB', 'requestDevice'], ['Serial', 'requestPort'],
   ['HID', 'requestDevice'], ['Bluetooth', 'requestDevice']
  ].forEach(function (pair) {
    each(function () {
      var ctor = self[pair[0]];
      if (ctor) {
        install(ctor.prototype, pair[1], function () {
          if (!(this instanceof ctor)) {
            return Promise.reject(new TypeError('Illegal invocation'));
          }
          return Promise.reject(deniedError('NotFoundError',
            'No device was selected.'));
        });
      }
    });
  });
  ['usb', 'serial', 'hid'].forEach(function (name) {
    each(function () {
      var target = navigator[name];
      if (!target) return;
      ['connect', 'disconnect'].forEach(function (type) {
        EventTarget.prototype.addEventListener.call(
          target, type, function (ev) {
            ev.stopPropagation();
            if (typeof ev.stopImmediatePropagation === 'function') {
              ev.stopImmediatePropagation();
            }
          }, true);
      });
    });
  });
  each(function () {
    var NativeNotification = self.Notification;
    if (typeof NativeNotification !== 'function') return;
    function Notification(title, options) {
      if (!(this instanceof Notification)) {
        throw new TypeError(
          "Failed to construct 'Notification': " +
          "Please use the 'new' operator.");
      }
      var opts = options && typeof options === 'object' ? options : {};
      var parts = eventFacade(Notification.prototype);
      var fields = {
        title: String(title),
        dir: opts.dir || 'auto',
        lang: opts.lang || '',
        body: opts.body || '',
        tag: opts.tag || '',
        icon: opts.icon || '',
        badge: opts.badge || '',
        image: opts.image || '',
        data: opts.data === undefined ? null : opts.data,
        renotify: !!opts.renotify,
        requireInteraction: !!opts.requireInteraction,
        silent: opts.silent === undefined ? null : !!opts.silent,
        vibrate: Array.isArray(opts.vibrate) ? opts.vibrate.slice() : [],
        timestamp: Date.now(),
        actions: []
      };
      var descriptors = {};
      Object.keys(fields).forEach(function (key) {
        descriptors[key] = {
          value: fields[key], enumerable: true, configurable: true
        };
      });
      Object.defineProperties(parts.facade, descriptors);
      ['click', 'show', 'error', 'close'].forEach(function (type) {
        defineHandler(parts, 'on' + type, type);
      });
      Object.defineProperty(parts.facade, 'close', {
        value: function () { /* never shown */ }
      });
      setTimeout(function () {
        try {
          EventTarget.prototype.dispatchEvent.call(
            parts.facade, new Event('error'));
        } catch (err) { /* ignore */ }
      }, 0);
      return parts.facade;
    }
    Notification.prototype = Object.create(NativeNotification.prototype);
    Object.defineProperty(Notification.prototype, 'constructor',
      { value: Notification, writable: true, configurable: true });
    Object.defineProperty(Notification, 'permission', {
      get: function () {
        try {
          return NativeNotification.permission === 'denied'
            ? 'denied' : 'default';
        } catch (err) {
          return 'denied';
        }
      },
      enumerable: true,
      configurable: true
    });
    Notification.maxActions = NativeNotification.maxActions || 0;
    Notification.requestPermission = function (callback) {
      if (typeof callback === 'function') {
        setTimeout(function () { callback('denied'); }, 0);
      }
      return Promise.resolve('denied');
    };
    var installed = false;
    try {
      self.Notification = Notification;
      installed = self.Notification === Notification;
    } catch (err) { /* fall through to defineProperty */ }
    if (!installed) {
      Object.defineProperty(self, 'Notification', {
        value: Notification, writable: true, configurable: true
      });
    }
  });
  each(function () {
    var parts = eventFacade(
      typeof ServiceWorkerContainer === 'function'
        ? ServiceWorkerContainer.prototype : null);
    var container = parts.facade;
    Object.defineProperties(container, {
      controller: { value: null, enumerable: true, configurable: true },
      ready: {
        value: new Promise(function () { /* never settles */ }),
        enumerable: true, configurable: true
      },
      register: {
        value: function () {
          return Promise.reject(new TypeError(
            "Failed to register a ServiceWorker: the site's " +
            "service worker cannot run under the proxy origin."));
        },
        configurable: true
      },
      getRegistration: {
        value: function () { return Promise.resolve(undefined); },
        configurable: true
      },
      getRegistrations: {
        value: function () { return Promise.resolve([]); },
        configurable: true
      },
      startMessages: {
        value: function () { /* no worker to start */ },
        configurable: true
      }
    });
    ['controllerchange', 'message', 'messageerror'].forEach(
      function (type) {
        defineHandler(parts, 'on' + type, type);
      });
    workerNavigatorProtos().forEach(function (proto) {
      if (!proto) return;
      try {
        Object.defineProperty(proto, 'serviceWorker', {
          get: function () {
            if (typeof WorkerNavigator === 'function' &&
                !(this instanceof WorkerNavigator)) {
              throw new TypeError('Illegal invocation');
            }
            return container;
          },
          enumerable: true,
          configurable: true
        });
      } catch (err) { /* the own property below still stands */ }
    });
    try {
      Object.defineProperty(navigator, 'serviceWorker', {
        value: container, enumerable: true, configurable: true
      });
    } catch (err) { /* the prototype getter still stands */ }
  });
  ['setAppBadge', 'clearAppBadge'].forEach(function (key) {
    each(function () {
      workerNavigatorProtos().forEach(function (proto) {
        install(proto, key, function (contents) {
          if (typeof WorkerNavigator === 'function' &&
              !(this instanceof WorkerNavigator)) {
            return Promise.reject(
              new TypeError('Illegal invocation'));
          }
          if (key === 'setAppBadge' && contents !== undefined) {
            if (typeof contents === 'bigint') {
              return Promise.reject(new TypeError(
                "The provided value is not of type " +
                "'unsigned long long'."));
            }
            try {
              Number(contents);
            } catch (err) {
              return Promise.reject(err);
            }
          }
          return Promise.resolve();
        });
      });
    });
  });
  each(function () {
    workerNavigatorProtos().forEach(function (proto) {
      if (!proto) return;
      try { delete proto.managed; } catch (err) {
        /* defined below */
      }
      if (typeof proto.managed !== 'undefined') {
        try {
          Object.defineProperty(proto, 'managed', {
            value: undefined, writable: true, configurable: true
          });
        } catch (err) {
          /* neither deletable nor definable */
        }
      }
    });
    if (typeof navigator.managed !== 'undefined') {
      try {
        Object.defineProperty(navigator, 'managed', {
          value: undefined, writable: true, configurable: true
        });
      } catch (err) { /* the prototype form still stands */ }
    }
  });
  each(function () {
    try { delete self.FileSystemObserver; } catch (err) {
      /* defined below */
    }
    if (typeof self.FileSystemObserver !== 'undefined') {
      try {
        Object.defineProperty(self, 'FileSystemObserver', {
          value: undefined, writable: true, configurable: true
        });
      } catch (err) {
        /* neither deletable nor definable */
      }
    }
  });
})();
`))},codecEncode:this.controller.config.codec.encode,codecDecode:this.controller.config.codec.decode}}}plugins=[];constructor(e,r,o={}){for(const s of(this.controller=e,this.element=r,this.options=o,this.id=g(),this.prefix=this.controller.prefix+this.id+"/",this.fetchHandler=new i.mK({crossOriginIsolated:self.crossOriginIsolated,context:this.context,transport:e.transport,async sendSetCookie(t,r){await e.persistCookies(),await e.propagateCookieSync(t.map(({url:e,cookie:t})=>({url:e.href,cookie:t})),r)},fetchBlobUrl:async e=>t.Sr.fromNativeResponse(await fetch(e)),fetchDataUrl:async e=>t.Sr.fromNativeResponse(await fetch(e))}),this.hooks={fetch:this.fetchHandler.hooks.fetch,init:i.Cx.create(),error:i.Cx.create()},r[n.I]=this,this.plugins=o.plugins??[],this.plugins)){for(const e of s.dependencies)if(!this.plugins.find(t=>t.name===e))throw Error(`Dependency ${e} not found for plugin ${s.name}`);s.install(this)}}getPlugin(e){let t=this.plugins.find(t=>t.name===e);if(!t)throw Error(`Plugin ${e} not found`);return t}back(){this.element.contentWindow?.history.back()}forward(){this.element.contentWindow?.history.forward()}reload(){this.element.contentWindow?.location.reload()}go(e,yoroxyInitiatorOrigin,yoroxyReferrer){let t=(0,i.Oy)(e,this.context,{origin:new URL(location.href),base:new URL(location.href)});try{let u=new URL(t,location.href);u.searchParams.set("$rfs",yoroxyReferrer&&yoroxyReferrer.url&&!yoroxyReferrer.opaque?this.context.interface.codecEncode(yoroxyReferrer.url):"");if(yoroxyReferrer&&yoroxyReferrer.opaque)u.searchParams.set("$so","3");if(yoroxyInitiatorOrigin)u.searchParams.set("$io",this.context.interface.codecEncode(yoroxyInitiatorOrigin));t=u.href}catch{}this.element.src=t} /* Yoroxy patch: a shell navigation names no referrer, and a navigation a page asked the shell for (a new tab, a named tab, a history step) names that page's origin as its initiator in codec form ($io, the second go argument), so its cookies are judged as a browser judges a navigation that page started; an address-bar navigation names none. A page-asked open also names that page as the referrer source in codec form ($rfs, the third go argument), so its Referer and fetch site stand as a browser sends them for a _blank open instead of an address-bar navigation's; a sandbox-opaque opener names no referrer and stands as the $so=3 opaque initiator. See vendor/scramjet/UPSTREAM.md */}})(),$scramjetController=o})();
