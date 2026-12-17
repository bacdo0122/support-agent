import { fitCommentTemplate, commentTemplateIssue } from '../lib/claude.mjs';
import { readFileSync } from 'node:fs';
const p = JSON.parse(readFileSync('data/pipeline.json','utf8')); const items=(Array.isArray(p)?p:(p.items??Object.values(p))).filter(i=>i.analysis);
let n=0;
for (const i of items) { const c=i.analysis.comment; if(!commentTemplateIssue(c)) continue; const f=fitCommentTemplate(c,i.analysis); n++;
  console.log('==',i.key,'issue after:',JSON.stringify(commentTemplateIssue(f.text))); if(n<=2) console.log(f.text.slice(0,1500)); }
