# Architecture

```text
React + Vite (5173)
      |  /api
Elysia on Bun (8001)
      |-- Postgres (5433)              projects, papers, passages, chats, files, notes, graph memory, experiments, a copy of the vectors
      |-- Qdrant (6333)                vector search over the passages
      |-- RustFS (9000)                the PDF files, over S3 (`files.ts`)
      |-- OpenRouter                   embeddings, reranker, language model and web search (or Exa with `EXA_API_KEY`)
      `-- arXiv API                    papers outside the library, literature agent only
```

This is the development setup. In the Docker image there is no Vite: the API also serves the built frontend, on port 8080.

The page says **project** and the code says `library`: they are the same thing.

## Adding a paper

1. `pdf.ts` reads the pages and cuts them into passages at headings and sentence ends. A passage never crosses a page or a section. The bibliography is skipped.
2. `embeddings.ts` turns each passage, with its paper title and section, into a vector.
3. One Postgres transaction saves the passages and marks the paper `indexed`, and its last step sends the vectors to Qdrant. If Qdrant fails, the transaction is undone. Search results are read from Postgres, so a half-indexed paper is never shown.
4. If any step fails, the paper is marked `failed` with the reason.
5. Its [experiments](#experiments) are read in the background.

## The agents

In Auto mode a router reads the message and hands it to one of five paths. Three answer from the library, one looks for new papers on arXiv, and one replies to greetings and questions about the app. Choosing a mode by hand skips the router. A sixth path, [Plan](#answering-a-question-plan), is chosen by hand or takes over from the research agent. The router, Compare and Gaps are workflows: code fixes their steps. In Plan, a model writes the steps once and code runs them. Only the research agent and the literature agent choose each step as they go.

```mermaid
flowchart TD
    question([Question]):::person --> memory["<b>Short memory</b><br/>completes a follow-up<br/>from the chat"]:::model
    memory --> router["<b>Router</b><br/>picks the mode<br/>and the papers"]:::model

    memory -.->|"Plan, chosen by hand"| plan
    agent -.->|"a few searches<br/>could miss something"| plan
    router -->|"any question about<br/>the papers"| research
    router -->|"compare two to<br/>five things"| compare
    router -->|"find gaps"| team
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
        agent["<b>Research agent</b><br/>plans its own<br/>searches"]:::model <-->|"up to 5 rounds"| tools["search_papers<br/>read_section<br/>recall_memory<br/>search_web"]:::data
    end

    subgraph compare [Compare]
        direction TB
        things["<b>Request reader</b><br/>names the things"]:::model --> aspects["<b>Aspect chooser</b><br/>3 to 5 aspects,<br/>after reading"]:::model
        aspects --> rows["<b>Row and score readers</b><br/>one aspect or table each"]:::model
        rows --> verify["Code checks quotes<br/>and copies scores"]:::code
        verify --> conclude["<b>Conclusion writer</b><br/>sees only checked facts"]:::model
    end

    subgraph team [Gaps]
        direction TB
        request["<b>Request reader</b><br/>finds language<br/>and topic"]:::model
        request --> reader1["<b>Paper reader</b><br/>reads one paper"]:::model
        request --> reader2["<b>Paper reader</b><br/>reads one paper"]:::model
        request --> readerN["<b>Paper reader</b><br/>reads one paper"]:::model
        reader1 & reader2 & readerN --> combiner["<b>Combiner</b><br/>finds what the<br/>notes share"]:::model
        combiner --> table["Code writes the<br/>lists and source<br/>numbers"]:::code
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
    compare --> answer
    team --> answer
    plan --> answer
    answer -->|"in Auto: not<br/>in the library"| explain["<b>Web explainer</b><br/>one web search,<br/>a short explanation"]:::model
    explain --> explained([Explanation with links,<br/>and a button to Find papers]):::person
    literature --> suggestions([Up to 15 papers<br/>with reasons]):::person
    suggestions -->|"user adds one"| library["Paper joins the library,<br/>ready to ask again"]:::code

    style research fill:none,stroke:#94a3b8
    style plan fill:none,stroke:#94a3b8
    style compare fill:none,stroke:#94a3b8
    style team fill:none,stroke:#94a3b8
    style literature fill:none,stroke:#94a3b8
    style chat fill:none,stroke:#94a3b8
    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

Purple is a language model, green is search, grey is code and orange is what the user sends, gets or decides. If the message does not say what to compare, or there are too many papers for Gaps, nothing is answered yet and the user picks the papers.

| Role | What the model decides | What code decides | File |
|---|---|---|---|
| Graph memory: reader | Which lasting facts a message or note states, and which earlier facts they end | Only words of the user are read. A fact without a real quote is dropped, and only a fact that was shown can be ended | `graph-memory.ts` |
| Short memory | The full question behind a follow-up | Which turns it sees. The user sees the completed question, and words from the papers never go to the web | `follow-up.ts` |
| Router | The mode, which papers the question names, and the language of the answer from the agent, Chat and the literature agent | Only real modes and papers count, and the number of papers has to fit | `route.ts` |
| Research agent | Which tool to use next, and when to stop | The first search, every limit, and which words may go to the web | `agent.ts` |
| Compare: request reader | Which two to five things to compare, and on what | Whether the library names them. Nothing is added or replaced | `compare.ts` |
| Compare: aspect chooser | Three to five aspects | It has seen passages first | `compare.ts` |
| Compare: row and score readers | The text of a cell, which rows are fair to compare, and the names of the columns | Quotes, numbers in a cell, and every score, which code copies itself | `compare.ts`, `table-rows.ts` |
| Compare: conclusion writer | What matters most | It sees only checked facts, and a point with another number is dropped | `compare.ts` |
| Gaps: request reader | The language and the topic | The form of the reply | `gaps.ts` |
| Gaps: paper reader | Notes about one paper | A note without a real quote is dropped. Five readers run at a time | `gaps.ts` |
| Gaps: combiner | Which notes belong together | The lists and the source numbers | `gaps.ts` |
| Gaps: checker | Which paper works on a gap, and what it leaves missing | Quotes and numbers, and whether the gap is open, partly done or done | `gaps.ts` |
| Gaps: study suggester | The ideas | It sees only gaps that are still open | `gaps.ts` |
| Literature agent | What to search on arXiv, and which papers to suggest | At most 3 searches and 15 papers. Only the user adds one | `literature.ts` |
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
| `search_papers` | One search: Qdrant finds the 50 closest passages and a reranker keeps 5 (`search.ts`, `rerank.ts`). With `paper`, it searches only that paper |
| `read_section` | The abstract, introduction, method, results or limitations of one paper, in reading order, at most 12 passages. `paper-parts.ts` maps section names to these parts. If a paper has no such section, it says so and searches the paper instead |
| `recall_memory` | The user's own notes, the papers they read, and remembered facts, also ended ones. It returns no sources, see [Memory](#memory) |

**Limits.** 5 rounds, 3 tool calls per round and $0.01 per question. At a limit the agent may no longer search and answers from what it has. Cost is checked between rounds, so the last call can go slightly over. Closing the page or pressing Stop ends the run.

**Failures.** A failing model or database ends the run with an error.

**Prompt injection.** The prompt tells the model that sources are data, but the code does not rely on that:

- The request fixes the library. No tool lets the model choose another one.
- No tool writes, deletes or opens a web address. `search_web` sends only words that the user typed, at most twice for one question, and gets back short parts of pages.
- Source text is escaped, so it cannot close its own tag.
- Citations of sources that do not exist are removed, and answers never show images.

## Answering a question: Plan

The agent decides its next step after each result. Plan writes all steps first, so the user can read, change or refuse them before anything runs (plan and execute, with a human in the loop).

Plan starts when the user chooses it, or takes over from the agent. While the agent does its first search, one small model call reads the question and the paper titles and decides whether a few searches could miss a part of the answer (`needsPlan` in `plan.ts`). So an ordinary answer does not wait for it. If the call fails, the agent answers. Questions about the user's notes always stay with the agent, because a plan cannot read them.

```mermaid
flowchart TD
    question([Question]):::person --> planner["<b>Planner</b><br/>writes up to 6 steps"]:::model
    planner -->|"unclear"| ask([One question<br/>with options]):::person
    ask --> planner
    planner --> check["Code checks the steps<br/>and estimates the cost"]:::code
    check -->|"web, or more than<br/>10 papers at OpenRouter"| approve([User runs, changes<br/>or cancels the plan]):::person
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

**The table.** After `check_all`, code adds a table with every paper: yes, not found, or could not be checked, and why. The writer once said "all papers" and named two. "Not found" is no proof, because a check reads only the closest passages. With more than 20 papers, those that do not fit are only named below it.

**Failures.** If some papers could not be checked, or the web search failed, the step and the answer say so. Any other failure ends the run with an error, and the plan waits again.

## The baseline: Quick

Quick answers with a fixed number of searches and cannot search again. It was a mode of its own until the agent was as good on simple questions (ADR-026 in `DECISIONS.md`). Now only the evaluation uses it, and `POST /api/chat/message`, which answers in one reply.

1. A small model call splits a question that needs several facts into up to four searches, and names the paper of each (`split-question.ts`). Code checks the paper numbers. A question about one fact is also searched inside its paper, if that is known. In a library of one paper, a question is searched as it is.
2. For the question and for each part, Qdrant finds the 50 closest passages and a reranker keeps 5 (`search.ts`, `rerank.ts`). The searches take turns to fill 10 places, so no part is crowded out.
3. Quick hands the numbered passages to the answer writer (`answer-writer.ts`). It answers from those only, or says they do not contain the answer.
4. The response holds the answer, and its sources with page numbers. The evaluation can turn the splitting off (mode `quick`).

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

## Compare

`compare.ts` compares two to five things: methods, variants of one method, models, datasets, ideas or papers. The question names them, or the user picks papers. The model decides what to look for, and code decides what may be shown.

```mermaid
flowchart TD
    question(["Question, or picked papers"]):::person --> request["<b>Request reader</b><br/>which things, which aspect,<br/>which language"]:::model
    request --> locate["Code looks for each name<br/>in the whole library"]:::code
    locate -->|"fewer than two found"| absent(["Says what is missing"]):::person
    locate --> passages["<b>Qdrant</b><br/>first passages that name<br/>several of the things"]:::data
    passages --> aspects["<b>Aspect chooser</b><br/>3 to 5 aspects"]:::model
    aspects --> rows["<b>Row reader</b>, one for each aspect<br/>a cell for each thing, with a quote"]:::model
    aspects --> tables["Code finds the rows of the<br/>things in one table"]:::code
    rows --> checked["Code checks quote and numbers.<br/>Empty cells are asked once more"]:::code
    tables --> columns["<b>Score reader</b><br/>chooses the rows and<br/>names the columns"]:::model --> copied["Code copies<br/>the numbers"]:::code
    checked & copied --> conclude["<b>Conclusion writer</b><br/>sees only checked facts"]:::model
    conclude --> answer(["Conclusion, table and scores,<br/>with sources"]):::person

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

- **Nothing is replaced.** If the library does not name a thing, the answer says so. The others are still compared if two are left.
- **A cell needs a quote** that its passage holds, and no number that the passage lacks. Otherwise it says "Not reported".
- **Scores come from one table only** (`table-rows.ts`). A row counts if it has the exact name, so "Self-X" is never taken for "X", and rows must have the same length. If the number of column names differs from the number of values, the scores are refused. Another base model or size is marked "Not equal".
- **A failed part does not lose the rest.** The answer names the aspect or the scores that could not be read.

### Known weaknesses

- **It was only tried by hand.** Eleven different questions were asked while it was built, most of them of earlier versions, so there is no accuracy figure. The last version was asked three.
- **It is slow.** With the provider of December 2026 a comparison takes one to two minutes. In one of the last three, one aspect did not come back in time.
- **Scores are missing** when no table holds two of the things, or when a row has an empty cell. A table with 15 columns timed out twice.
- **"Not equal" has not been seen on a real table**, only in tests.
- **A cell can hold the opinion of a rival.** The Reflexion paper calls Self-Refine limited, and the cell gives that as a fact, with the source.
- **Whether a quote supports the cell** is not checked, only that the passage holds the quote.

## Gaps

`gaps.ts` is a fixed pipeline for 1 to 20 papers. It reads the chosen papers, and then looks for each gap in the whole library, because a false gap can send someone to a research topic that is already done.

```mermaid
flowchart LR
    question([Request and<br/>chosen papers]):::person --> request["<b>Request reader</b><br/>finds language<br/>and topic"]:::model
    request --> find["<b>Qdrant</b><br/>passages of<br/>each paper"]:::data --> reader["<b>Paper reader</b><br/>one per paper,<br/>takes notes"]:::model --> check["Drop notes without<br/>a real quote"]:::code
    check --> group["<b>Combiner</b><br/>groups notes<br/>into gaps"]:::model
    group --> search["<b>Qdrant and reranker</b><br/>search the other papers<br/>of the library"]:::data --> judge["<b>Gap checker</b><br/>which paper works on it,<br/>and what is left?"]:::model
    judge --> label["Check quote and numbers,<br/>then decide: open, partly<br/>done or already done"]:::code --> ideas["<b>Study suggester</b><br/>only for what is left"]:::model --> answer([Answer with<br/>sources]):::person

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

The readers note limitations and future work that the authors state themselves. The result is up to six gaps and up to four ideas for a study. The checker never says "open" or "done" itself. It names the work and what that work leaves missing, and code decides from that. A paper that could not be read and a gap that could not be checked are named, and an unchecked gap is not called open.

What to know about its answers:

- **"Still open" means open in this library.** A paper outside it may have filled the gap.
- **It is slow.** The two trials with five papers took about 3 minutes and 40 seconds with the provider of December 2026.
- **The checker can miss work.** In the second trial it named CRAG and Self-RAG for unhelpful search results, but not REALM for training the retriever and the language model together.
- **"Already done" has only been seen in tests.** With the real model something was always left, so the gaps were "partly done".
- **Whether a quote supports the note** is not checked, only that the passage holds the quote.
- **The gaps have not been graded.** The prompts were changed once after reading the first trial, on the same five papers.

## Literature review

**Review** in the form **Tools** writes a review of 2 to 20 papers on one topic and saves it as a file. The chat shows its summary. Auto recognises a request for a review and fills in the topic and papers, but only the user starts it. The order and the checks are code. The files in `api/src/skills/literature-review` tell the models what to note, how to group and how to write.

```mermaid
flowchart TB
    topic([Topic and papers]) --> plan["<b>Question planner</b><br/>3 to 5 questions"]:::model
    plan --> readers["<b>Readers</b><br/>one for each paper, five at a time, twice,<br/>and once for its row in the table"]:::model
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
- **The table of papers is written by code.** Method, tested on and limitations come from one extra call for each paper, and a cell without a real quote is "Not stated". The results are the first claims of the paper.
- **What failed is shown, and the rest goes on.** A reader gets one minute. Without a second reading, one is used. Without links, the findings are grouped by question. Without a writer, the findings are listed as they were read. Only when no paper can be read, the review fails.
- **Saved comparisons and gaps can go in.** `toReviewFile` in `reviews.ts` adds them as sections, with new source numbers and otherwise unchanged. No model rewrites them.
- **Storage.** The review is a file with its text and sources, and keeps its links and counts next to them. It stays the same after a paper is deleted, and does not change when a paper is added.

The checks cannot tell whether a sentence without numbers says more than its claims do, and a wrong link still slips through now and then.

## Experiments

After a paper is indexed, `experiments.ts` reads it once more in the background, three papers at a time. A paper can be used before that is done.

1. Code takes the passages about results, and two of the abstract.
2. One model call lists each experiment: method, data, baselines and scores, with a quote (`experiment-reader.ts`).
3. Code drops a row whose quote is not in its passage, or whose method or data the text does not name. A score counts only if it is in the quote, or in a table row of that method. Otherwise the row stays and the score is empty.

So the table separates a paper that tested something on a dataset from one that only mentions it. A paper that fails is named with its reason, and read again when the user asks. The chat does not use this table yet, and its quality has not been measured.

## Research plan

```mermaid
flowchart TB
    start([A gap or an own idea]):::person --> next["Which part has no answer yet?"]:::code
    next -->|"question, hypothesis,<br/>method, data"| suggest["<b>Suggestions</b><br/>two or three, with sources"]:::model
    table[("Passages and<br/>experiments")]:::data --> suggest
    suggest --> you([You choose or<br/>write your own]):::person
    next -->|"time, tools, cost"| you
    you --> next
    next -->|"every part has an answer"| write["<b>Writer</b><br/>background, steps, risks"]:::model
    write --> file[(File)]:::data

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

- **Code decides when it is complete** (`nextPart` in `proposal.ts`). "I do not know yet" is an answer, and the file then says "Not decided yet". Nothing is filled in for the user.
- **The user does not wait for suggestions.** The answer field is there at once, and an earlier answer can be changed.
- **Suggestions are checked.** One with a number that its sources do not have is dropped. For data, it must name data that a paper of the project tested on.
- **A question that was already tested is marked** (`findTested`). A model compares the question with the experiments and only names rows. The method, data and score that the user sees come from the table. The finished plan is checked the same way, also when the user wrote the question. If the check fails, the plan says so.
- **The file says who decided what**: from a paper with its page, written by the user, or suggested by the AI.
- **It makes no claim to be new.** The file says that the idea was compared only with the papers in the project.

It is saved as the answer of its chat turn (`proposals.ts`), so it is still there after a reload.

## Files

A file is a comparison, a list of gaps, a literature review, a research plan or an answer of the chat (`project-files.ts`, table `files`). An answer of the chat is kept when the user clicks **Save to Files**, and each of the others as soon as it is made. It is Markdown with the sources as they were shown. The API copies the answer from the saved chat, so a browser cannot save made-up sources. Files are never searched when a question is answered.

`blocks.ts` cuts the text into headings, paragraphs, list items and tables. The file keeps the blocks that came out of a checked step, and any other block is shown as "Edited by hand", or as "Your words" in a research plan. A file has a version, and a change made on an old one is refused.

A file can be saved for Word, which gets the shown text as HTML with a list of sources, and as BibTeX (`bibtex.ts`). For BibTeX the titles of the cited papers go to arXiv, because the app does not know authors or years. Only an exact title counts, and other papers get an entry to fill in by hand.

```mermaid
flowchart TB
    part([Marked part and a wish]) --> editor["<b>File editor</b><br/>sentences that name their sources"]:::model
    editor -->|"needs more, once"| search["Search in the project"]:::data --> editor
    editor --> check["Does every sentence have a source,<br/>and do its numbers come from it?"]:::code
    check -->|"no: asked once more,<br/>then refused"| editor
    check --> suggestion["Old and new text,<br/>side by side"]:::code
    suggestion -->|"user accepts"| file[(File)]
    suggestion -->|"user refuses"| gone([Nothing changes])
    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f766e,stroke:#115e59,color:#ffffff
```

- **The model returns sentences with source numbers, and code writes the Markdown** (`file-editor.ts`).
- **Text without a source may stay, but not be added.** A sentence without a source passes only if it was in the part already. What the user wrote by hand keeps its mark.
- **The suggestion is stored with the file**, so it is still there after a reload. It is dropped when the text changes.
- **The checks cannot tell whether a sentence says the same as its source.** That is why the user sees both texts.

## Chats

Every answered question is saved in Postgres with its sources (`chats.ts`). A plan that waits for the user is saved the same way, and its answer takes its place.

## Memory

| Memory | What it holds | Who writes it | Where |
|---|---|---|---|
| Short | The turns of one chat | The app | `follow-up.ts`, from the saved chat |
| Graph | Facts about the user and their work, for one library and every chat | A model, from what the user wrote | `graph-memory.ts`, Postgres |
| Long | Notes, and papers marked as read, for one library and every chat | Only the user | `memory.ts`, Postgres |

Short and long follow the terms of [LangGraph](https://docs.langchain.com/oss/javascript/concepts/memory): short memory belongs to one chat, long memory to all of them. The graph memory follows [Graphiti](https://github.com/getzep/graphiti). The answer cache below is no memory of an agent. It only saves paying twice for one question.

### Short memory

Before a message is answered, one small model call reads it together with the last three turns. "And the newest version?" after a question about ROS 2 becomes "What is the newest version of ROS 2?". The steps show this as "Understood as", and the completed question is then answered, or planned, like any other. A message that is complete stays as it was typed, and the first message of a chat needs no call.

The agent also gets the last six turns as messages in the state of its LangGraph graph, so "make that shorter" works on its earlier answer. They are loaded from the saved chat and not from a LangGraph checkpointer, because Plan, Compare and Review answer in the same chat without that graph. Old source numbers are cut out, and the prompt says that an earlier answer is no source, so a fact about a paper is looked up again. This is a rule in the prompt and not checked by code. Compare and Gaps chosen by hand do not read the chat. The language of a one or two word English message, such as "hi", also comes from the last three messages (`chooseRoute`).

### Graph memory

```mermaid
flowchart LR
    episode([Message or note]):::person --> reader["<b>Reader</b><br/>notes facts, and<br/>which ones ended"]:::model
    reader --> check["Drop a fact without<br/>a real quote"]:::code
    check --> graph[("Entities and facts<br/>Postgres")]:::data
    question([Question]):::person --> search["By meaning, by words,<br/>and along the graph"]:::data
    graph --> search --> agent["Agent<br/>in any chat"]:::model

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

- **Episodes, entities, facts.** An episode is a message or a note. A fact links two entities, such as User, USES, PopQA, and names the episode it came from. Deleting the chat or the note deletes its facts.
- **Facts have a time.** When the user moves from PopQA to TriviaQA, the old fact gets an end and stays. So "what did I use before?" has an answer.
- **In the background.** A message is read after its answer, one at a time, so no answer waits for it. If that fails, Notes says why, and the message is not tried again.
- **Search.** The agent gets the eight facts that fit best. With more than eight, three lists are joined by reciprocal rank fusion: by vector, by words, and facts that share an entity with the best ones.
- **Only the user's words.** Answers and papers are never read, so text in a PDF cannot plant a fact.
- **Private.** The traces hold only how many facts were read. A fact from a note makes the whole answer private, like the note itself.
- **What is simpler than Graphiti.** One model call finds entities, facts and contradictions, where Graphiti uses several. There are no summaries of entities and no communities, and the search along the graph goes one step.

### Answer cache

A question that was answered before comes back with the same answer and sources, without a model or a search. It works in Auto and Agent, for every chat of the library. The answer says when it was written, and **Search again** skips the memory.

An answer is saved under a key made of the question, the mode, the focused paper, the model, and the papers as they are at that moment. A paper that is added, removed or indexed again changes the key, so an old answer is not found any more.

- **Only the same question counts.** Case, spaces and marks at the end may differ. Questions that only look alike do not count: "the batch size of REALM" and "of DPR" need different answers. A message of one or two words is never remembered, because it takes its language from the chat.
- **Not every answer is kept.** Left out are answers that stopped at a limit, had a failed step, found nothing, or used the user's notes. An explanation from the web counts for 24 hours. An answer that mixes papers and web is not kept.
- **It is not a source.** The old answer is shown again. No model reads it.
- **Deleting a chat forgets its answers.**

### Notes

```mermaid
flowchart LR
    you([You]):::person -->|"write a note,<br/>mark as read"| store[("Notes<br/>Postgres")]:::data
    store --> recall["recall_memory"]:::code
    recall --> agent["Agent<br/>in any chat"]:::model

    classDef model fill:#6d4aff,stroke:#4c2fd1,color:#ffffff
    classDef code fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef data fill:#0f9f83,stroke:#0a6b58,color:#ffffff
    classDef person fill:#f59e0b,stroke:#b45309,color:#1c1917
```

- **No model writes a note.** The user writes it under an answer, and it is linked to the papers that answer cites.
- **A note is never evidence.** `recall_memory` returns no sources, so an answer can repeat a note but cannot cite it. Whether a paper agrees needs a search. Notes are data and not instructions, because a note can hold text copied from a paper.
- **Private.** Notes do not go to Langfuse. After the agent has read them, its searches and answer stay out as well. They do go to the language model that answers. If a follow-up is completed with words from such an answer, the completed question is traced like any question.
- **Who uses it.** Only the agent, also when Auto chooses it. Plan, Compare and Gaps do not read it.

