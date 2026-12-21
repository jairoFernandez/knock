import test from "node:test";
import assert from "node:assert/strict";
import { renderDiagram, DiagramError } from "../.test-dist/src/diagrams.js";
import { markdownToHtml } from "../.test-dist/src/notesMarkdown.js";

const svg = (src, lang) => renderDiagram(src, lang);
const count = (s, re) => (s.match(re) ?? []).length;

test("flowchart: nodes, edges, labels, shapes", () => {
  const out = svg(`graph TD
  A[Start] --> B{Is it ok?}
  B -->|yes| C(Done)
  B -- no --> D[[Retry]]
  D --> B
  C --> E((End))`);
  assert.match(out, /^<svg /);
  for (const t of ["Start", "Is it ok?", "Done", "Retry", "End", "yes", "no"]) assert.match(out, new RegExp(`>${t.replace("?", "\\?")}<`));
  assert.equal(count(out, /<path class="dg-edge/g) >= 5, true);
  assert.match(out, /<polygon class="dg-node"/); // diamond
  assert.match(out, /<ellipse class="dg-node"/); // circle
});

test("flowchart: chains, & groups, direction, subgraph and styles", () => {
  const out = svg(`flowchart LR
  A & B --> C --> D
  subgraph one [Group one]
    C
    D
  end
  classDef hot fill:#f96,stroke:#333
  class A hot
  style B fill:#bbf`);
  assert.equal(count(out, /class="dg-group"/g), 1);
  assert.match(out, /Group one/);
  assert.match(out, /style="fill:#f96;stroke:#333"/);
  assert.match(out, /style="fill:#bbf"/);
  // 4 edges: A-C, B-C, C-D... = 3 real edges (A->C, B->C, C->D)
  assert.equal(count(out, /<path class="dg-edge"/g), 3);
});

test("flowchart: cycles and self loops do not hang", () => {
  const out = svg("graph TD\nA-->B\nB-->C\nC-->A\nA-->A");
  assert.match(out, /<svg /);
  assert.equal(count(out, /<path class="dg-edge/g), 4);
});

test("flowchart: text is escaped and style values are filtered", () => {
  const out = svg('graph TD\nA["<img src=x onerror=alert(1)>"] --> B\nstyle A fill:url(javascript:alert(1))');
  assert.doesNotMatch(out, /<img/);
  assert.doesNotMatch(out, /javascript:/);
  assert.match(out, /&lt;img/);
});

test("sequence: participants, messages, notes, blocks, activation", () => {
  const out = svg(`sequenceDiagram
  autonumber
  participant A as Alice
  actor B as Bob
  A->>+B: Hello Bob
  B-->>-A: Hi Alice
  Note over A,B: a note
  loop Every minute
    A->>A: think
  end
  alt ok
    A-)B: async
  else fail
    A-xB: lost
  end`);
  for (const t of ["Alice", "Bob", "1. Hello Bob", "2. Hi Alice", "a note", "[Every minute]", "[ok]", "[fail]"]) assert.ok(out.includes(`>${t}<`) || out.includes(t), t);
  assert.equal(count(out, /class="dg-group"/g), 2);
  assert.match(out, /dg-edge dotted/);
});

test("class diagram: members, inheritance and cardinality", () => {
  const out = svg(`classDiagram
  class Animal {
    <<abstract>>
    +String name
    +eat() void
  }
  Animal <|-- Duck
  Animal <|-- Fish : is a
  Duck "1" *-- "many" Egg
  Duck : +swim()`);
  for (const t of ["Animal", "Duck", "Fish", "Egg", "+String name", "+eat() void", "+swim()", "«abstract»", "is a", "many"]) assert.ok(out.includes(t), t);
  assert.equal(count(out, /class="dg-head hollow"/g) >= 2, true);
  assert.equal(count(out, /class="dg-head"/g) >= 1, true); // filled diamond
});

test("state diagram: start, end, labels, composite", () => {
  const out = svg(`stateDiagram-v2
  [*] --> Idle
  Idle --> Running : start
  state Running {
    [*] --> Warm
    Warm --> Hot
  }
  Running --> [*]`);
  for (const t of ["Idle", "Running", "start", "Warm", "Hot"]) assert.ok(out.includes(`>${t}<`), t);
  assert.equal(count(out, /class="dg-solid"/g) >= 3, true);
  assert.equal(count(out, /class="dg-group"/g), 1);
});

test("ER diagram: entities, attributes and crow's feet", () => {
  const out = svg(`erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ LINE_ITEM : contains
  CUSTOMER {
    string name PK
    int age
  }`);
  for (const t of ["CUSTOMER", "ORDER", "LINE_ITEM", "places", "contains", "name", "PK", "age"]) assert.ok(out.includes(`>${t}<`), t);
});

test("pie chart", () => {
  const out = svg(`pie showData title Pets
  "Dogs" : 386
  "Cats" : 85
  "Rats" : 15`);
  assert.match(out, />Pets</);
  assert.equal(count(out, /class="dg-slice"/g), 3);
  assert.match(out, /Dogs \[386\]/);
  assert.match(out, /79%/);
});

test("uml blocks: PlantUML sequence, class and state", () => {
  const seq = svg(`@startuml
  participant "Web app" as W
  actor User
  User -> W : click
  W --> User : page
  note right of W : cached
  @enduml`, "uml");
  assert.match(seq, />Web app</);
  assert.match(seq, />click</);
  assert.match(seq, /<polygon class="dg-head"/);
  const cls = svg(`@startuml
  interface Shape
  class Circle {
    +radius : double
  }
  Shape <|.. Circle
  @enduml`, "uml");
  assert.ok(cls.includes("«interface»") && cls.includes("+radius : double"));
  const st = svg("@startuml\n[*] --> A\nA --> B : go\nB --> [*]\n@enduml", "uml");
  assert.ok(st.includes(">go<"));
});

test("errors are DiagramError, never a crash", () => {
  assert.throws(() => svg("gantt\n title x"), DiagramError);
  assert.throws(() => svg(""), DiagramError);
  assert.throws(() => svg("graph TD\n"), DiagramError);
  assert.throws(() => svg("pie\n nothing"), DiagramError);
  assert.throws(() => svg("classDiagram\n"), DiagramError);
});

test("layout is deterministic", () => {
  const src = "graph LR\nA-->B\nA-->C\nB-->D\nC-->D\nD-->A";
  assert.equal(svg(src), svg(src));
});

test("notes: ```mermaid / ```uml blocks render, bad ones show the source", () => {
  const ok = markdownToHtml("```mermaid\ngraph TD\nA-->B\n```");
  assert.match(ok, /class="note-code note-diagram"/);
  assert.match(ok, /<svg /);
  assert.match(ok, /data-code-action="copy"/);
  assert.match(ok, /<pre hidden><code>graph TD\nA--&gt;B<\/code><\/pre>/);
  const bad = markdownToHtml("```mermaid\ngantt\n```");
  assert.match(bad, /note-diagram-error/);
  assert.match(bad, /not supported/);
  assert.doesNotMatch(bad, /<svg/);
  assert.match(markdownToHtml("```plantuml\n@startuml\nA -> B : x\n@enduml\n```"), /<svg /);
});
