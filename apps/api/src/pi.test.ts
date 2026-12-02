import { test, expect } from "vitest";
import { projectText } from "./pi.js";

test("stream projection omits prior turns, reasoning, tool content and failed attempts",()=>{
  const assistant=(text:string,stopReason="stop")=>({role:"assistant",stopReason,content:[{type:"text",text},{type:"thinking",thinking:"private"}]});
  const view={
    entries:[
      {id:1,model:[assistant("prior")]},
      {id:2,model:[{role:"user",content:[{type:"text",text:"prompt"}]}]},
      {id:3,model:[assistant("partial discarded","aborted")]},
      {id:4,model:[assistant("Checking. ","toolUse")]},
      {id:5,model:[{role:"toolResult",content:[{type:"text",text:"tool result"}]}]},
    ],
    docs:{"pi.live":{generation:{message:assistant("Three")}}}
  };
  expect(projectText(view,1)).toBe("Checking. Three");
  expect(projectText({...view,docs:{},entries:[...view.entries,{id:6,model:[assistant("Three apples.")]}]},1)).toBe("Checking. Three apples.");
});
