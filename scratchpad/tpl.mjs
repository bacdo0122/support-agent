import { commentTemplateIssue } from '../lib/claude.mjs';
import { readFileSync } from 'node:fs';
const p = JSON.parse(readFileSync('data/pipeline.json','utf8')); const items=(Array.isArray(p)?p:(p.items??Object.values(p))).filter(i=>i.analysis);
for(const i of items){const c=i.analysis.comment; const iss=commentTemplateIssue(c); if(iss) console.log("==",i.key,i.analysis.type,i.createdAt,i.analysis.commentBy??'-',i.office?"office":"single",iss,"| posted:",i.comment?.state,"\n",String(c).slice(0,300));}
