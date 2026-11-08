import { useEffect, useRef, useState } from "react";
import { useHertaBridge } from "../../context/HertaBridgeContext.js";
import type { PluginRequest, PluginReply, PluginSnapshot } from "../../../shared/prompt-plugins.js";
import "../../styles/prompt-plugins.css";
import { Icon } from "../Icon.js";
import { SettingHint } from "../Settings/SettingHint.js";
import { Toggle } from "../Settings/Toggle.js";
import { ExecutablePluginSettings } from "./ExecutablePluginSettings.js";
const scopeLabel=(scope:"chat"|"workbench"|"both")=>scope==="chat"?"聊天":scope==="workbench"?"工作台":"聊天与工作台";
const example = "{\n  \"schemaVersion\": 1,\n  \"id\": \"local.herta-review\",\n  \"name\": \"黑塔的代码检查\",\n  \"version\": \"1.0.0\",\n  \"description\": \"把检查要求整理为工作台草稿。\",\n  \"actions\": [\n    {\n      \"id\": \"review\",\n      \"title\": \"检查当前问题\",\n      \"scope\": \"workbench\",\n      \"prompt\": \"请检查以下问题，先说明发现，再给出必要修改。区分已验证结果和仍需确认的内容。\\n\\n{{request}}\",\n      \"inputs\": [\n        {\n          \"id\": \"request\",\n          \"label\": \"需要检查什么？\",\n          \"type\": \"text\",\n          \"required\": true\n        }\n      ]\n    }\n  ]\n}";
export function PluginSettings(){
 const [copied,setCopied]=useState(false);
 const {bridge}=useHertaBridge();const [snapshot,setSnapshot]=useState<PluginSnapshot>({revision:0,items:[]}),[preview,setPreview]=useState<Extract<PluginReply,{ok:true}>["preview"]>(),[busy,setBusy]=useState(false),[error,setError]=useState(""),[remove,setRemove]=useState<string|null>(null),[reset,setReset]=useState(false);const live=useRef(true);
 useEffect(()=>{live.current=true;void run({kind:"list"});return()=>{live.current=false;};},[bridge]);
 useEffect(()=>{const id=preview?.id;return()=>{if(id)void bridge.promptPlugins?.({kind:"discard",previewId:id}).catch(()=>{});};},[preview?.id,bridge]);
 async function run(input:PluginRequest){if(!bridge.promptPlugins){setError("此版本暂不提供插件接口。");return;}setBusy(true);setError("");try{const result=await bridge.promptPlugins(input);if(!live.current)return;if(!result.ok){setError(result.message);return;}setSnapshot(result.snapshot);setPreview(result.preview);setRemove(null);setReset(false);}catch{if(live.current)setError("插件操作未完成，请刷新后重试。");}finally{if(live.current)setBusy(false);}}
 // R166: card rows like the other Settings pages. The group's heading, its
 // "?" and its actions share one line (the "?" stays outside the heading, so
 // the heading's name is just its text); each plugin is a row with a switch,
 // and its actions and removal fold under it.
 return <><section className="prompt-plugin-settings" aria-label="提示词插件">
  <div className="plugin-group-head">
   <h3>提示词插件</h3>
   <SettingHint title="提示词插件">把常用说明收进书架，使用时放入草稿。</SettingHint>
   <div className="plugin-buttons"><button type="button" disabled={busy||snapshot.damaged} onClick={()=>void run({kind:"preview"})}>从文件安装 / 更新</button><button type="button" disabled={busy} onClick={()=>void run({kind:"list"})}>刷新</button><button type="button" onClick={()=>{void navigator.clipboard.writeText(example).then(()=>setCopied(true),()=>setError("复制失败，请重试。"));}}>{copied?"示例已复制":"复制插件示例"}</button></div>
  </div>
  {error&&<p role="alert">{error}</p>}
  {snapshot.damaged&&<div role="alert" className="plugin-panel"><p>插件记录无法读取，原文件仍保留。</p><div className="plugin-buttons"><button type="button" disabled={busy} onClick={()=>void run({kind:"restore"})}>恢复上次有效备份</button><button type="button" disabled={busy} onClick={()=>setReset(true)}>另存损坏记录并重新开始</button></div>{reset&&<div><p>损坏的记录会另存保留，插件列表将清空，需要重新安装插件；消息和草稿不受影响。</p><div className="plugin-buttons"><button type="button" disabled={busy} onClick={()=>void run({kind:"reset"})}>确认重新开始</button><button type="button" disabled={busy} onClick={()=>setReset(false)}>取消</button></div></div>}</div>}
  {preview&&<section className="plugin-panel" aria-label="安装预览"><h4>{preview.manifest.name} · {preview.manifest.version}</h4>{preview.manifest.description&&<p>{preview.manifest.description}</p>}<p>{preview.existing?`更新 ${preview.existing.manifest.version} → ${preview.manifest.version}；保留启停状态。`:"安装后启用，仅提供草稿快捷操作。"}</p>
   {preview.manifest.actions.map(a=><details className="herta-fold" key={a.id}><summary><Icon name="chevronRight" className="herta-fold-mark"/><span className="herta-fold-label">{a.title}</span><span className="herta-fold-text">{scopeLabel(a.scope)}</span></summary><div className="herta-fold-body"><pre>{a.prompt}</pre>{a.inputs.map(i=><p key={i.id}>{i.label} · {i.required?"必填":"可选"}{i.options?` · ${i.options.join(" / ")}`:""}</p>)}</div></details>)}
   <div className="plugin-buttons"><button type="button" disabled={busy||preview.identical} onClick={()=>void run({kind:"install",previewId:preview.id,revision:snapshot.revision})}>{preview.identical?"已安装相同内容":preview.existing?"确认更新":"安装并启用"}</button><button type="button" disabled={busy} onClick={()=>setPreview(undefined)}>取消</button></div></section>}
  {!snapshot.damaged&&!snapshot.items.length&&<p className="plugin-empty">尚无插件。可以让黑塔按插件格式制作一个，再从文件安装。</p>}
  {snapshot.items.map(item=><article className="settings-row plugin-row" key={item.manifest.id}>
   <div className="settings-row-text"><h4 className="settings-row-title">{item.manifest.name} <span className="plugin-version">{item.manifest.version}</span></h4>{item.manifest.description&&<p className="settings-row-desc">{item.manifest.description}</p>}</div>
   <div className="settings-row-control"><Toggle checked={item.enabled} disabled={busy} ariaLabel={`启用${item.manifest.name}`} onChange={enabled=>void run({kind:"enable",id:item.manifest.id,enabled,revision:snapshot.revision})}/></div>
   <details className="herta-fold"><summary><Icon name="chevronRight" className="herta-fold-mark"/><span className="herta-fold-text">{item.manifest.actions.length} 个快捷操作</span></summary><div className="herta-fold-body">
    {item.manifest.actions.map(a=><details className="herta-fold" key={a.id}><summary><Icon name="chevronRight" className="herta-fold-mark"/><span className="herta-fold-text">{a.title}</span></summary><div className="herta-fold-body"><pre>{a.prompt}</pre></div></details>)}
    <div className="plugin-buttons"><button type="button" disabled={busy} onClick={()=>setRemove(item.manifest.id)}>移除</button></div></div></details>
   {remove===item.manifest.id&&<div role="alert" className="plugin-panel"><p>移除此插件？原始文件、消息和已插入的草稿会保留。</p><div className="plugin-buttons"><button type="button" disabled={busy} onClick={()=>void run({kind:"remove",id:item.manifest.id,revision:snapshot.revision})}>确认移除</button><button type="button" disabled={busy} onClick={()=>setRemove(null)}>取消</button></div></div>}
  </article>)}
 </section><ExecutablePluginSettings /></>;
}
