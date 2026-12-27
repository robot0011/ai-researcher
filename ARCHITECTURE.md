# Architecture

```text
React + Vite (5173)
      |  /api
Elysia on Bun (8001)
      |-- Postgres (5433)              libraries, papers, passages, chats, notes, a copy of the vectors
      |-- Qdrant (6333)                vector search over the passages
      |-- Neo4j (7687)                 findings, concepts, datasets, metrics, a copy of the notes
      |-- OpenRouter                   embeddings, reranker, language model and web search
      `-- arXiv API                    papers outside the library, literature agent only
```

This is the development setup. In the Docker image there is no Vite: the API also serves the built frontend, on port 8080.

## Adding a paper

1. `pdf.ts` reads the pages and cuts them into passages at headings and sentence ends. A passage never crosses a page or a section. The bibliography is skipped.
2. In parallel, `embeddings.ts` turns each passage, with its paper title and section, into a vector, and `extract.ts` asks the model for entities, relations and findings. A second call checks the findings: one that cannot be quoted from its passage is dropped. A last call lists the datasets, retrievers and parts of the experiments, each with a quote. The passage that holds the quote is stored on the link.
3. One paper at a time, a model call names the family and task of each method, using the names the library already has. The graph is then saved in Neo4j. Then one Postgres transaction saves the passages and marks the paper `indexed`, and its last step sends the vectors to Qdrant. If Qdrant fails, the transaction is undone. Search results are read from Postgres, so a half-indexed paper is never shown.
4. If any step fails, the paper is marked `failed` with the reason and its graph is removed.

## The agents

In Auto mode a router reads the message and hands it to one of four paths. Two answer from the library, one looks for new papers on arXiv, and one replies to greetings and questions about the app. Choosing a mode by hand skips the router. A fifth path, [Plan](#answering-a-question-plan), is only chosen by hand. The router, Compare and Gaps are workflows: code fixes their steps. In Plan, a model writes the steps once and code runs them. Only the research agent and the literature agent choose each step as they go.

```mermaid
flowchart TD
    question([Question]):::person --> memory["<b>Short memory</b><br/>completes a follow-up<br/>from the chat"]:::model
    memory --> router["<b>Router</b><br/>picks the mode<br/>and the papers"]:::model

    memory -.->|"Plan, chosen by hand"| plan
    router -->|"any question about<br/>the papers"| research
    router -->|"compare, or find gaps"| team
    router -->|"asks for new papers"| literature
    router -->|"greeting, or about the app"| chat

    subgraph plan [Plan]
        direction TB
        planner["<b>Planner</b><br/>writes all steps"]:::model --> approve["User approves<br/>web or big plans"]:::person
        approve --> steps["Code runs<br/>the steps"]:::code
        steps --> reviewer["<b>Source reviewer</b><br/>adds searches once"]:::model
        reviewer --> planwriter["<b>Plan answer writer</b>"]:::model
    end

    subgraph research [Agent]
        direction TB
        agent["<b>Research agent</b><br/>plans its own<br/>searches"]:::model <-->|"up to 5 rounds"| tools["search_papers<br/>query_facts<br/>explore_graph<br/>follow_links"]:::data
    end

    subgraph team [Compare and Gaps]
        direction TB
        request["<b>Request reader</b><br/>finds language<br/>and topic"]:::model
        request --> reader1["<b>Paper reader</b><br/>reads one paper"]:::model
        request --> reader2["<b>Paper reader</b><br/>reads one paper"]:::model
        request --> readerN["<b>Paper reader</b><br/>reads one paper"]:::model
        reader1 & reader2 & readerN --> combiner["<b>Combiner</b><br/>finds what the<br/>notes share"]:::model
        combiner --> table["Code writes the<br/>table, lists and<br/>source numbers"]:::code
    end

    subgraph literature [Find papers]
        direction TB
        scout["<b>Literature agent</b><br/>suggests papers,<br/>never answers"]:::model <-->|"up to 3 searches"| arxiv["arXiv<br/>titles and abstracts"]:::data
    end

    subgraph chat [Chat]
        direction TB
        talk["<b>Chat reply</b><br/>no search,<br/>states no facts"]:::model
    end

    research --> answer([Answer with sources]):::person
    team --> answer
    plan --> answer
    answer -->|"in Auto: not<br/>in the library"| explain["<b>Web explainer</b><br/>one web search,<br/>a short explanation"]:::model
    explain --> explained([Explanation with links,<br/>and a button to Find papers]):::person
    literature --> suggestions([Up to 5 papers<br/>with reasons]):::person
    suggestions -->|"user adds one"| library["Paper joins the library,<br/>ready to ask again"]:::code

    style research fill:none,stroke:#94a3b8
    style plan fill:none,stroke:#94a3b8
    style team fill:none,stroke:#94a3b8
    style literature fill:none,stroke:#94a3b8
    style chat fill:none,stroke:#94a3b8
    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

Purple is a language model, green is search, grey is code and orange is what the user sends, gets or decides. If the number of papers does not fit Compare or Gaps, nothing is answered yet and the user picks the papers.

| Role | What the model decides | What code decides | File |
|---|---|---|---|
| Short memory | The full question behind a follow-up | Which turns it sees. The user sees the completed question, and words from the papers never go to the web | `follow-up.ts` |
| Router | The mode, which papers the question names, and the language of the answer from the agent, Chat and the literature agent | Only real modes and papers count, and the number of papers has to fit | `route.ts` |
| Research agent | Which tool to use next, and when to stop | The first search and every limit | `agent.ts` |
| Request reader | The language and the topic | The form of the reply | `paper-tasks.ts` |
| Paper reader | Notes about one paper | A note without a real passage is dropped. Five readers run at a time | `paper-tasks.ts` |
| Combiner | Which notes belong together | The table and the source numbers | `paper-tasks.ts` |
| Literature agent | What to search on arXiv, and which papers to suggest | At most 3 searches and 5 papers. Only the user adds one | `literature.ts` |
| Web explainer | The words of the explanation | One search. A link that the search did not return is removed | `web.ts` |
| Planner | The steps, or one question back when the message is unclear | Which steps exist, that every paper is real, and whether the user must approve | `plan.ts` |
| Paper checker | Whether one paper meets a condition | A yes without a real passage does not count. Eight checks run at a time | `plan-run.ts` |
| Source reviewer | Which searches are still missing | One review, with at most three extra searches, in the library only | `plan-run.ts` |
| Plan answer writer | The words of the answer | It sees only what the steps found, and citations of sources that do not exist are removed | `plan-run.ts` |
| Chat reply | The words of the reply | It gets no passages and no tools. Only the router can choose it. A question sent here by mistake goes on to the agent | `small-talk.ts` |

The other roles are one model call each, in an order fixed by code. All of them use the same model, with different prompts.

## Answering a question: Agent

`agent.ts` is a LangGraph loop. `POST /api/chat/agent` streams each step as one JSON object per line. The first search is always the user's own question, and code runs it, not the model.

```mermaid
flowchart LR
    question([Question]):::person -->|"first search,<br/>set by code"| tools["<b>tools</b><br/>up to 3 calls at once"]:::data
    tools --> limit{"Limit<br/>reached?"}:::code
    limit -->|"no"| agent["<b>agent</b><br/>search again<br/>or answer"]:::model
    agent -->|"search again"| tools
    limit -->|"yes"| last["<b>answer</b><br/>must answer now"]:::model
    agent -->|"answer"| check["Remove citations<br/>that do not exist"]:::code
    last --> check
    check --> done([Answer]):::person

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

`tools`, `agent` and `answer` are the nodes of the LangGraph graph.

| Tool | What it does |
|---|---|
| `search_papers` | One search: Qdrant finds the 50 closest passages and a reranker keeps 5 (`search.ts`, `rerank.ts`), plus up to 3 passages that the graph links to the ones it found. With `paper`, it searches only that paper and follows no links |
| `read_section` | The abstract, introduction, method, results or limitations of one paper, in reading order, at most 12 passages. `paper-parts.ts` maps section names to these parts. If a paper has no such section, it says so and searches the paper instead |
| `query_facts` | Results by method, comparison, dataset or metric, across papers |
| `explore_graph` | Findings about one method, model, task, dataset or concept, across papers |
| `follow_links` | What a name uses, extends, was tested on or was compared with, and what uses it, each with a passage that names it |
| `recall_memory` | The user's own notes, the papers they read, and what to read next. It returns no sources, see [Memory](#memory) |

**When it uses the graph.** The graph tools are always there, and the model decides when to call them. Letting a separate model call decide that first was measured, was no better, and was removed. See "Does the graph help?" in the [README](README.md).

**Limits.** 5 rounds, 3 tool calls per round and $0.01 per question. At a limit the agent may no longer search and answers from what it has. Cost is checked between rounds, so the last call can go slightly over. Closing the page or pressing Stop ends the run.

**Failures.** A failing model or database ends the run with an error.

**Prompt injection.** The prompt tells the model that sources are data, but the code does not rely on that:

- The request fixes the library. No tool lets the model choose another one.
- No tool writes, deletes or opens a web address.
- Source text is escaped, so it cannot close its own tag.
- Citations of sources that do not exist are removed, and answers never show images.

## Answering a question: Plan

The agent decides its next step after each result. Plan writes all steps first, so the user can read, change or refuse them before anything runs (plan and execute, with a human in the loop).

```mermaid
flowchart TD
    question([Question]):::person --> planner["<b>Planner</b><br/>writes up to 6 steps"]:::model
    planner -->|"unclear"| ask([One question<br/>with options]):::person
    ask --> planner
    planner --> check["Code checks the steps<br/>and estimates the cost"]:::code
    check -->|"web, or more<br/>than 10 papers"| approve([User runs, changes<br/>or cancels the plan]):::person
    check -->|"cheap"| run
    approve -->|"checked again"| run["Code runs the steps,<br/>independent ones together"]:::code
    run <--> tools["search · check_all<br/>search_each · web"]:::data
    run --> review["<b>Source reviewer</b><br/>names missing searches, once"]:::model
    review --> writer["<b>Plan answer writer</b>"]:::model
    writer --> answer([Answer with sources]):::person

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

| Step | What it does |
|---|---|
| `search` | Finds passages about one fact, in one paper or in the whole library |
| `check_all` | Asks a small model call about every paper whether it meets a condition. For questions that want a list |
| `search_each` | Looks for one fact in every paper that `check_all` found |
| `web` | One web search. Always waits for the user, who sees the exact words that are sent |

- Code decides when to ask the user, never the model.
- The planner sees the question and the paper titles, but no passage. A web step therefore cannot carry text from inside a paper, and the reviewer cannot add one.
- A waiting plan is saved in its chat, so it is still there after closing the page. It can run only once. If it fails, is stopped, or the API restarts, it waits again.
- The files are `plan.ts` (writes and checks the steps), `plan-run.ts` (runs them) and `answer-plan.ts` (joins both), behind `POST /api/chat/plan`, `/plan/run` and `/plan/cancel`.

**Limits.** 6 steps, 100 papers for `check_all`, 20 papers for `search_each` and 3 extra searches. At $0.05 the review is skipped and the answer is written from what was found.

**Failures.** If some papers could not be checked, or the web search failed, the step and the answer say so. Any other failure ends the run with an error, and the plan waits again.

## The baseline: Quick

Quick answers with a fixed number of searches and cannot search again. It was a mode of its own until the agent was as good on simple questions (ADR-026 in `DECISIONS.md`). Now only the evaluation uses it, and `POST /api/chat/message`, which answers in one reply.

1. A small model call splits a question that needs several facts into up to four searches, and names the paper of each (`split-question.ts`). Code checks the paper numbers. A question about one fact is also searched inside its paper, if that is known. In a library of one paper, a question is searched as it is.
2. For the question and for each part, Qdrant finds the 50 closest passages and a reranker keeps 5 (`search.ts`, `rerank.ts`). The searches take turns to fill 10 places, so no part is crowded out.
3. Quick hands the numbered passages to the answer writer (`answer-writer.ts`). It answers from those only, or says they do not contain the answer.
4. The response holds the answer, its sources with page numbers, and the part of the graph behind them. The evaluation can turn the splitting off (mode `quick`).

## When the library has no answer

In Auto mode, a topic that the library does not cover is explained in a few sentences from the web (`web.ts`), instead of only saying that nothing was found. The answer is marked as not from the user's papers, and the button below it starts the literature agent.

1. The agent looks in the library first and marks its answer as not found. This takes a few searches, so an explanation comes after about 25 to 60 seconds.
2. One model call searches the web once, through OpenRouter, and explains the topic with links.
3. Code turns the links into source numbers and removes every link that the search did not return.

This is skipped when the question names a paper or the user focused on one, because the web cannot say what that paper holds. If the search fails, the step shows the reason and the first answer stays. Only the question is sent, never text from the papers.

## Finding papers on arXiv

The literature agent starts in three ways: Auto sends it a request such as "find papers about X", the user chooses the mode Find papers, or the user clicks the button under an answer. The button stands out when the model marked its answer as not in the library, or cited nothing. `literature.ts` runs the same LangGraph loop as the research agent, with its own prompt and one tool.

```mermaid
flowchart LR
    question([Request, or question<br/>without an answer]):::person --> agent["<b>Literature agent</b><br/>chooses words,<br/>reads abstracts"]:::model
    agent <-->|"up to 3 searches"| arxiv["arXiv"]:::data
    agent --> list([Up to 5 papers,<br/>each with a reason]):::person
    list -->|"user adds one"| download["Code downloads<br/>the PDF"]:::code
    download --> library["Added like<br/>an upload"]:::data
    library -->|"user asks about it"| answer([Answer with pages]):::person

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

- The agent never answers the question, because it reads only abstracts.
- It cannot download anything. The download address is built by code from a checked arXiv id, redirects are refused, and the file must be a PDF of at most 50 MB.
- A query is cut to eight plain words, which limits what could leak through it. Searches run one at a time.
- If every search fails, the user sees an error and not an empty list.

## Compare and Gaps

`paper-tasks.ts` is a fixed pipeline, behind `POST /api/chat/task`. Both modes read the papers in the same way and differ in what they do with the notes.

```mermaid
flowchart TD
    question([Request and chosen papers]):::person --> request["<b>Request reader</b><br/>finds language and topic"]:::model
    request --> each

    subgraph each [For every paper, five at a time]
        direction LR
        find["<b>Qdrant</b><br/>about 20 passages<br/>of this paper"]:::data --> reader["<b>Paper reader</b><br/>takes notes"]:::model --> check["Drop notes without<br/>a real passage"]:::code
    end

    each --> notes["All notes, with their passages"]:::code
    notes --> compare
    notes --> gaps

    subgraph compare [Compare]
        direction TB
        table["Code writes the table,<br/>one column per paper"]:::code
        differ["<b>Combiner</b><br/>names what stands out"]:::model
    end

    subgraph gaps [Gaps]
        direction TB
        group["<b>Combiner</b><br/>groups notes into gaps<br/>and suggests studies"]:::model --> list["Code drops gaps<br/>without a note"]:::code
    end

    compare --> cite["Code adds the source numbers"]:::code
    gaps --> cite
    cite --> answer([Answer with sources]):::person

    style each fill:none,stroke:#94a3b8
    style compare fill:none,stroke:#94a3b8
    style gaps fill:none,stroke:#94a3b8

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

| | Compare | Gaps |
|---|---|---|
| Papers | 2 to 5 | 1 to 20 |
| What the readers note | Problem, method, data, results and limitations, plus the topic if the user names one | Limitations and future work the authors state themselves |
| Result | A table and what stands out | Up to six gaps, and up to four ideas for a study |

A reader sees about twenty passages of its paper and returns notes with passage numbers. A note without a real passage is dropped. The table, the lists and the source numbers are written by code, so a citation always points to a passage that was read. If a paper cannot be read, the answer names it.

## Literature review

The page **Reviews** writes a review of 2 to 20 papers on one topic and keeps it. The order and the checks are code. The files in `api/src/skills/literature-review` tell the models what to note, how to group and how to write.

```mermaid
flowchart TB
    topic([Topic and papers]) --> plan["<b>Question planner</b><br/>3 to 5 questions"]:::model
    plan --> readers["<b>Readers</b><br/>one for each paper, five at a time, twice"]:::model
    readers --> quotes["Is every quote in the paper?"]:::code
    quotes --> linker["<b>Linker</b><br/>themes, and pairs to compare"]:::model
    linker --> checker["<b>Link checker</b><br/>what each passage varied and measured"]:::model
    checker --> kind["Supports, contradicts, or other conditions?"]:::code
    kind --> writer["<b>Review writer</b><br/>sentences that name their claims"]:::model
    writer --> sentences["Does every sentence have claims,<br/>and do they hold its numbers?"]:::code
    sentences --> saved[(Postgres)]
    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
```

- **A reader sees one paper.** All readers get the same questions, because with only the topic each noted something else at every run.
- **The model never names the kind of a link.** It says what two passages varied and measured, and `checkLinks` derives the kind.
- **The writer never sees a passage.** It gets claims, themes and links. A sentence without a claim, or with a number that its claims do not have, is left out.
- **What failed is shown.** The page counts what the checks removed, and names the papers without results and those that could not be read.
- **Storage.** Topic, claims, links, sources and text are stored apart, as they were written. A review stays the same after a paper is deleted, and does not change when a paper is added.

The checks cannot tell whether a sentence without numbers says more than its claims do, and a wrong link still slips through now and then.

## Chats

Every answered question is saved in Postgres with its sources (`chats.ts`). A plan that waits for the user is saved the same way, and its answer takes its place.

## Memory

| Memory | What it holds | Who writes it | Where |
|---|---|---|---|
| Short | The last three turns of one chat | The app | `follow-up.ts`, from the saved chat |
| Long | Notes, and papers marked as read, for one library and every chat | Only the user | `memory.ts`, Postgres |
| Answers | Questions that were answered before in any chat of one library | The app | `answer-memory.ts`, on the saved chats in Postgres |
| Graph | The same notes and papers, linked to papers and names | Code, as a copy of the long memory | `memory.ts`, Neo4j |

### Short memory

Before a message is answered, one small model call reads it together with the last three turns. "And the newest version?" after a question about ROS 2 becomes "What is the newest version of ROS 2?". The steps show this as "Understood as", and the completed question is then answered, or planned, like any other. A message that is complete stays as it was typed, and the first message of a chat needs no call.

Earlier answers only explain what the user means. They are never a source, so every claim still has a page or a link. Compare and Gaps chosen by hand do not read the chat. The language of a one or two word English message, such as "hi", also comes from the last three messages (`chooseRoute`).

### Answer memory

A question that was answered before comes back with the same answer and sources, without a model or a search. It works in Auto and Agent, for every chat of the library. The answer says when it was written, and **Search again** skips the memory.

An answer is saved under a key made of the question, the mode, the focused paper, the model, and the papers as they are at that moment. A paper that is added, removed or indexed again changes the key, so an old answer is not found any more.

- **Only the same question counts.** Case, spaces and marks at the end may differ. Questions that only look alike do not count: "the batch size of REALM" and "of DPR" need different answers. A message of one or two words is never remembered, because it takes its language from the chat.
- **Not every answer is kept.** Left out are answers that stopped at a limit, had a failed step, found nothing, or used the user's notes. An explanation from the web counts for 24 hours.
- **It is not a source.** The old answer is shown again. No model reads it.
- **Deleting a chat forgets its answers.**

### Long memory and graph memory

```mermaid
flowchart LR
    you([You]):::person -->|"write a note,<br/>mark as read"| store[("Long memory<br/>Postgres")]:::data
    store -->|"copied and linked<br/>by code"| graphdb[("Graph memory<br/>Neo4j")]:::data
    graphdb --> next["Papers that share names,<br/>not opened yet"]:::code
    store --> recall["recall_memory"]:::code
    next --> recall
    recall --> agent["Agent<br/>in any chat"]:::model

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

```text
(Reader)-[:HAS_READ]->(Paper)
(Reader)-[:WROTE]->(Note)-[:FROM]->(Paper)      (Note)-[:ON]->(Entity)
```

The knowledge graph holds what papers say. The memory holds what the user did and concluded. They meet at papers and names, so a note on CRAG leads to papers that share its names. A name that few papers share counts more, and a name from a note counts more than one from a paper that was read. A shared name does not mean that one paper cites the other.

- **No model saves anything.** The user writes a note under an answer, and it is linked to the papers that answer cites. Code finds the names in it, by the spellings the graph knows.
- **A note is never evidence.** `recall_memory` returns no sources, so an answer can repeat a note but cannot cite it. Whether a paper agrees needs a search. Notes are data and not instructions, because a note can hold text copied from a paper.
- **Postgres decides.** Each change saves the note and replaces the copy in Neo4j in one step. If Neo4j fails, the change is undone. The copy is made again when the API starts and when a paper is indexed, because that replaces the paper in the graph.
- **Private.** Notes do not go to Langfuse. After the agent has read them, its searches and answer stay out as well. They do go to the language model that answers. If a follow-up is completed with words from such an answer, the completed question is traced like any question.
- **Who uses it.** Only the agent, also when Auto chooses it. Plan, Compare and Gaps do not read it.

## Graph

```text
(Paper)-[:HAS_SECTION]->(Section)-[:HAS_PASSAGE]->(Chunk)
(Paper)-[:FINDS]->(Finding)-[:EVIDENCED_BY]->(Chunk)
(Paper)-[:MENTIONS]->(Entity)
(Finding)-[:ABOUT|COMPARED_TO|TESTED_ON]->(Entity)      (Finding)-[:REPORTS_METRIC]->(Metric)
(Entity)-[:IS_A|SOLVES|USES|EXTENDS|COMPARED_WITH|EVALUATED_ON]->(Entity)
```

`ontology.ts` holds the semantic model: an entity is a method, model, task, dataset or concept, and each relation is allowed only between certain kinds. Different names for one thing get one entity. Entities are shared between papers. Everything else, and each relation between entities, belongs to one paper. A relation from the list of what the experiments used also stores the passage it was read in, so `follow_links` can cite the right page. For the others, `follow_links` looks for a passage that names both ends, and leaves the link out if there is none.

From a passage, the graph reaches another through an entity both findings share, or through two methods of one family. Sharing something rare counts more than sharing something common.
