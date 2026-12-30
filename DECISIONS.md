# DECISIONS.md - Architectural Decision Records (ADR)

This document records the key architectural decisions made during the design and implementation of the AI Researcher application, outlining the context, considered alternatives, and consequences of each choice.

---

## ADR-001: KùzuDB as Primary Graph Database Instead of Neo4j

- **Status**: Superseded by ADR-009
- **Context**: GraphRAG requires high-performance multi-hop graph traversal across papers, concepts, findings, and chunks. Neo4j is the industry standard but requires a running Docker container or Neo4j Desktop instance, consuming 2–4 GB of RAM and introducing setup friction.
- **Decision**: Adopt **KùzuDB** as the embedded property graph database.
- **Consequences**:
  * *Pros*: In-process C++ columnar engine (like DuckDB for graphs). Zero Docker or background server setup required. Supports openCypher syntax. Instant local startup and lightning-fast join/traversal performance.
  * *Cons*: Requires file-path storage (`graph.kuzu`) in v0.11+ and careful connection lifecycle management to avoid file lock collisions during reloads.

---

## ADR-002: Qdrant with Local Disk Fallback for Vector Storage

- **Status**: Superseded by ADR-008
- **Context**: Dense vector similarity search is needed for text chunks and entity descriptions.
- **Decision**: Use **Qdrant** configured with dual-mode connectivity: attempts connection to `QDRANT_HOST:6333` (Docker target), and falls back seamlessly to embedded disk storage (`QDRANT_PATH=./data/qdrant`) if Docker is offline.
- **Consequences**:
  * *Pros*: Zero developer setup required to start coding; identical query code works both locally and inside Docker containers. High-performance HNSW index and rich payload filtering.

---

## ADR-003: Bun + Turborepo Monorepo Architecture

- **Status**: Superseded by ADR-007. Bun stays, Turborepo is gone.
- **Context**: The application contains a Python FastAPI backend and a React Vite frontend. Running multiple terminal windows manually degrades developer experience.
- **Decision**: Use **Turborepo** managed by **Bun** in the root directory.
- **Consequences**:
  * *Pros*: Single command (`bun run dev`) executes both backend and frontend concurrently with color-coded live logs. Sub-second dependency installation via Bun.
  * *Cons*: Requires `backend/dev.js` to ensure the Python virtual environment is invoked cross-platform without shell path splitting on Windows.

---

## ADR-004: Native openCypher for GraphRAG + LangGraph for Agentic Orchestration

- **Status**: Superseded by ADR-007. Queries are still written by hand, now in TypeScript.
- **Context**: Need to decide whether to use LangChain/LangGraph for the entire stack or write custom retrieval logic.
- **Decision**:
  1. Use **Native Python + openCypher** for GraphRAG retrieval (`graph_rag.py`) to maintain 100% control over Cypher queries, chunk hierarchy, and avoid LangChain's rigid abstractions.
  2. Use **LangGraph** specifically for the **Autonomous Research Agent Loop** (`discovery` $\rightarrow$ `reasoner` $\rightarrow$ `latex_writer`).
- **Consequences**:
  * *Pros*: Best of both worlds: zero bloat and maximum speed for direct RAG queries, combined with resilient cyclical state management for multi-step agent research workflows.

---

## ADR-005: Official `google-genai` SDK over Deprecated `google-generativeai`

- **Status**: Superseded by ADR-007. OpenRouter is the only model provider.
- **Context**: Google officially deprecated the `google-generativeai` package in favor of the unified `google-genai` SDK.
- **Decision**: Migrate all Gemini generation and embedding calls to `from google import genai` (`google-genai>=2.0.0`).
- **Consequences**:
  * *Pros*: Eliminates `FutureWarning` notices, ensures long-term API support, and standardizes `genai.Client` interfaces.

---

## ADR-006: Hybrid Development Mode (Docker for Databases, Local for Code)

- **Status**: Accepted. The databases are now Postgres and Neo4j.
- **Context**: Full Docker containerization during active coding can introduce file-watching latency on Windows (WSL2/Hyper-V).
- **Decision**: Support and recommend the **Hybrid Workflow**: run database containers (`docker compose up -d postgres qdrant`) in Docker, while running FastAPI and Vite directly on the host OS via `bun run dev`. Full containerization (`docker compose up --build`) remains available for deployment.
- **Consequences**:
  * *Pros*: Instant sub-second HMR and code reloading, direct IDE debugger attachment, and simple logging.

---

## ADR-007: TypeScript for the Whole Application

- **Status**: Accepted (December 2026)
- **Context**: The backend was Python and the frontend TypeScript. Types were written twice, and the project needed two toolchains.
- **Decision**: Rewrite the backend with **Elysia on Bun**. A set of 15 questions was measured on the Python version first, and Python was removed only after the new version did at least as well.
- **Consequences**:
  * *Pros*: One language and one install. Found sources went from 12 to 15 of 15, and exact pages from 8 of 12 to 15 of 15. Measuring also showed that the old re-ranker made results worse, so it was dropped.
  * *Cons*: Python has more PDF and machine learning libraries. The LaTeX paper writer was not carried over.

---

## ADR-008: pgvector Instead of Qdrant

- **Status**: Superseded by ADR-018
- **Context**: Qdrant's embedded mode is not available from JavaScript, so it would need its own server next to Postgres.
- **Decision**: Keep vectors in **Postgres with pgvector**, without a vector index for now.
- **Consequences**:
  * *Pros*: A paper and its vectors are saved and deleted in one transaction. Exact search never misses a match.
  * *Cons*: Exact search slows down as passages grow. An HNSW index is the next step when that happens.

---

## ADR-009: Neo4j Instead of KùzuDB

- **Status**: Accepted (December 2026)
- **Context**: The KùzuDB package for JavaScript is no longer supported. Plain Postgres tables were considered, since most queries are one or two steps.
- **Decision**: Use **Neo4j Community**. Finding related passages walks four relationships, which Cypher expresses directly.
- **Consequences**:
  * *Pros*: A maintained graph database with its own browser for exploring the data.
  * *Cons*: One more server using memory, and two databases to keep in step. Papers are deleted from Neo4j first so that a failed delete can be repeated.

---

## ADR-010: LangGraph.js for the Agent, Next to a Quick Mode

- **Status**: Accepted (December 2026)
- **Context**: Some questions need several searches or a source outside the library. A free-running agent can loop, spend money and follow text hidden in a PDF.
- **Decision**: Build the loop as an explicit graph in **LangGraph.js** with three read-only tools and limits on rounds, calls and cost. Keep the single-search answer as **Quick** mode.
- **Consequences**:
  * *Pros*: The limits are edges in the graph and are tested with a fake model. Quick mode is the baseline for judging whether the agent is worth its cost.
  * *Cons*: LangChain packages are large for one loop. LangChain does not pass on OpenRouter's price per call, so it is read from the raw response.

---

## ADR-011: Langfuse Tracing Written by Hand, Without Passage Text

- **Status**: Accepted (December 2026)
- **Context**: A wrong or expensive answer cannot be explained without seeing each search and model call. Langfuse has a LangChain integration, but Quick mode does not use LangChain, the integration does not see OpenRouter's price per call, and it would send whole passages from private papers.
- **Decision**: Record the steps with the **Langfuse SDK** at the few places that call a model or search. Send the title and page of each source, never its text. Without keys, nothing is sent.
- **Consequences**:
  * *Pros*: Both modes have the same kind of trace, with real costs. A failed delivery is printed and does not break an answer.
  * *Cons*: Debugging a bad answer needs the paper open next to the trace. New model calls have to be recorded by hand. The model's hidden reasoning is not recorded, because it quotes passages.

---

## ADR-012: pdf.js to Mark the Cited Passage

- **Status**: Accepted (December 2026)
- **Context**: A page number still leaves the reader searching a whole page. The browser's own PDF viewer opens a page but cannot be told to mark text in it.
- **Decision**: Draw the page with **pdf.js** and mark the passage the model read, not one sentence, because the model cites passages. The match ignores whitespace and must otherwise be exact. If it fails, the page still opens and the viewer says that nothing was marked.
- **Consequences**:
  * *Pros*: All passages of the three sample papers (276, now 288) are found, and the marked text equals the passage each time. The API also reads PDFs with pdf.js, which is why the texts agree.
  * *Cons*: The viewer adds about 1.7 MB, loaded when the first source is opened. Printing needs the browser's viewer in a new tab. Other papers have not been measured.

---

## ADR-013: Passages Follow Sections, and Embeddings Include the Title

- **Status**: Accepted (December 2026)
- **Context**: Cutting every 150 words mixed sections in 98 of 276 passages. Marking them in the PDF made it visible: a question about the method also marked the names of the authors.
- **Decision**: Find headings by font and numbering, cut at headings and sentence ends, and store the section of each passage. Embed the paper title and section together with the text. A paper without known headings is still cut at sentences.
- **Consequences**:
  * *Pros*: A marked passage belongs to one section, and the source shows its name. The right source ranks first for 11 of 15 questions instead of 8.
  * *Cons*: The better ranking comes mostly from the title, not from the sections: with only the section name, one source was lost. The variant was chosen on the same small set of questions. Headings were checked on three arXiv papers that share one font family. Text under a heading that is not recognised keeps the name of the section before it.

---

## ADR-014: The Agent Starts With the User's Own Question

- **Status**: Accepted (December 2026)
- **Context**: On questions about one fact, the agent answered 76 of 96 correctly and the single search of quick mode 89. The agent turned the question into keywords and never searched for the question itself.
- **Decision**: Code, not the model, runs `search_papers` with the question before the model is asked anything. It is shown as a step and counts as a round. The model then searches with its own words if it needs more.
- **Consequences**:
  * *Pros*: 92 of 96 on those questions, and 151 of 177 on all trial questions instead of 138. An answer costs about half as much, because the model often needs no second search.
  * *Cons*: No gain on questions that need several facts (32 of 54, before 35). The model stops earlier there. One of the three rounds is always used. The library is searched even when the question is about arXiv only.

---

## ADR-015: Rerank Fifty Passages Down to Five

- **Status**: Accepted (December 2026)
- **Context**: With 20 papers, the passage that answers a question was often found by the vectors but ranked below the five that the model reads.
- **Decision**: Take 50 passages by vector distance and let a reranking model (`cohere/rerank-5-fast` on OpenRouter) choose five. It reads the question together with the title, section and text of each passage. A failure is shown as an error and does not fall back to the old order.
- **Consequences**:
  * *Pros*: The passage with the answer is among the five for 29 of 30 questions about one fact, before 21. The agent answers 48 of 50 correctly, before 44, and cites the expected passage 40 of 44 times, before 26.
  * *Cons*: About one second and $0.00024 more for every search, and one more outside service that can fail. This cost does not count towards the agent's cost limit. The exam is now too easy to measure further gains.

---

## ADR-016: Paper Tasks Are a Fixed Pipeline, Not an Agent

- **Status**: Accepted (December 2026)
- **Context**: Comparing papers and finding research gaps need every chosen paper to be read. The research agent decides for itself what to look up, so it can skip a paper.
- **Decision**: Read each paper in its own model call, a few at a time, and combine the notes in one last call (`api/src/paper-tasks.ts`). The models only return notes with passage numbers. Code writes the table, the lists and the citations, and drops a note without a real source.
- **Consequences**:
  * *Pros*: Every chosen paper is read. A citation cannot point to a passage that was not read. The number of model calls is known before the start.
  * *Cons*: The steps are fixed, so a new kind of task needs new code. A reader sees about twenty passages, not the whole paper, so "Not found" means not found in those.
- **Learned from trials with the real model**:
  * Readers that chose the language themselves wrote one column in Chinese. The language is now decided once.
  * Asked to write in Indonesian, the model also translated the names of the kinds of notes, and those notes were dropped silently. Kinds are now numbers, and a reply without one usable note is an error.
  * Introductions describe what earlier work lacked, which was reported as an open gap. The gap task no longer reads them on purpose.

---

## ADR-017: Auto Is a Router, Not an Agent That Calls Agents

- **Status**: Accepted (December 2026)
- **Context**: The user had to know the difference between Agent, Quick, Compare and Gaps before asking anything.
- **Decision**: One small model call (`api/src/route.ts`) names the mode, the papers and the language of the question. Code checks the reply and runs the chosen mode unchanged. If the number of papers does not fit, the user picks them. Auto is the default, its choice is shown and saved with the answer, and the other modes can still be chosen by hand.
- **Consequences**:
  * *Pros*: The mode was right for 26 of 26 trial questions and for 18 of 18 kept for the end. It costs about $0.00006 and one second. The tested pipelines did not change, and a question takes one path, so its cost stays predictable.
  * *Cons*: Claude wrote these questions and their expected modes, and the prompt was adjusted on the trial ones. A question that needs two modes gets one. About two thirds of the `library` questions go to Quick, whose answers have not been measured on 20 papers.
- **Learned from trials with the real model**:
  * Without examples in the prompt, 8 in 100 questions about one detail in two papers went to Compare, which answers with a whole table.
  * 3 in 100 replies used a wrong key. The router asks once more, and a second bad reply is shown as an error.
  * Quick answered 4 in 100 questions in Chinese, although told to use the language of the question. Repeating the rule did not help. Naming the language did: 0 of 128 through Auto. Quick chosen by hand does not have this fix.

---

## ADR-018: Qdrant for Vector Search, Rebuildable From Postgres

- **Status**: Accepted (December 2026)
- **Context**: The owner wants the app to be able to grow well beyond 20 papers. The exact search of pgvector reads every passage each time.
- **Decision**: Search in **Qdrant** (`api/src/vectors.ts`), filtered by library and paper. Postgres keeps the text and a copy of each vector. The API copies missing vectors to Qdrant when it starts, which also moved the existing papers.
- **Consequences**:
  * *Pros*: Qdrant builds an HNSW index by itself when a collection grows, and has hybrid search and quantization to try next. Its data can be lost or rebuilt without paying for embeddings.
  * *Cons*: One more server, and one more thing that stops answers when it is down. Vectors are stored twice. Two stores cannot share a transaction, so the vectors are written last and results are checked against Postgres.
  * *Not a gain yet*: On 20 papers the top 50 passages are the same as with pgvector for all 50 questions, and a search takes about as long. At this size Qdrant also searches exactly. An HNSW index in pgvector would have been the smaller change.

---

## ADR-019: A Separate Agent Finds Papers, and Only the User Adds Them

- **Status**: Accepted (December 2026), as a prototype
- **Context**: When the library has no answer, the user had to leave the app to find a paper. The research agent could search arXiv, but it mixed abstracts of unread papers into answers that otherwise cite pages.
- **Decision**: A second agent (`api/src/literature.ts`) suggests papers and does not answer. The research agent loses its arXiv tool. The two meet only in the library: one suggests what to add, the other reads it. Code downloads a paper after the user clicks. Only arXiv is searched for now. Auto sends requests for new papers to it, and it can be chosen by hand or with the button under an answer.
- **Consequences**:
  * *Pros*: Every library answer rests on text the app has read. No text from arXiv can start a download. Both agents share one loop, so the limits are the same code.
  * *Cons*: arXiv matches words, so a paper that uses other terms is missed, and most fields are thin there. Auto sometimes sends a question about the user's own papers here: one of 64 in the last two trial runs.
  * *Measured*: In the last run, all 10 trial questions gave a list with a paper on the topic, for about $0.001 and 6 seconds each. The prompt was adjusted on these same questions and the check only looks at titles, so this shows that it works, not how good it is.
- **Learned from trials with the real model**:
  * Told to use the language of the question, it wrote four of six English lists in Chinese. The language is now named by a separate small call.
  * Auto first sent "find where my papers discuss reranking" to arXiv. The prompt now says what counts as the library, which made this rare but did not end it.
  * arXiv ranks a word anywhere in a record like one in the title. Asking for both brought back the main survey on graph neural networks and the original LoRA paper.
  * Counting citations does not show that the library has no answer: the agent often cites what it found instead. With a mark in the reply, the button was right for 48 of 48 answers. Before, it was right for 14 of 24 answers of the research agent.

---

## ADR-020: Greetings Get a Reply Without a Search, but No Facts

- **Status**: Accepted (December 2026)
- **Context**: Auto sent every message to a search. A greeting would be answered with five passages and a note that the library does not cover it.
- **Decision**: Auto can choose `chat`: one model call without passages or tools (`api/src/small-talk.ts`). It is a path of the router and not an agent, because it has no steps to choose. It may talk about the app but not state facts, so that every fact still comes with a page. An empty library now goes through the router too.
- **Consequences**:
  * *Pros*: A greeting costs about $0.0001. A new user with an empty library is told how to start, and can ask for papers right away.
  * *Cons*: A message such as "explain that more" that the memory of the chat cannot complete gets a request for the topic.
  * *Measured*: The mode was right for 40 of 40 trial questions and for 26 of 28 kept for the end. The two misses were a request to write code, which went to chat, and a question about "my papers", which went to arXiv.
- **Learned from trials with the real model**: "Halo" was read as English 12 of 12 times. One example in the prompt fixed it.
- **Changed after the first real use**: "versi ros2 terakhir apa hayo?" went to chat because of its playful tone, and the reply asked the user to send the question again. The router now has an example of a playful question. Because a router will be wrong again, chat can also hand a question over: it replies `NEEDS_SEARCH`, and the app goes on with Quick and shows both choices. In the same chat, "hi" after five Indonesian messages got an English reply, so the language of an English message of one or two words now comes from the three messages before it. Code decides when, because the same rule in the prompt of the router made it misread whole sentences. Measured after that: the router was right for 43 or 44 of 45 trial questions in each run, and which ones it missed changed. It sent this same question to chat again, but chat handed it over 4 of 4 times. It also handed over the request to write code, and kept replying to greetings.

---

## ADR-021: Explain a Topic From the Web When the Library Lacks It

- **Status**: Accepted (December 2026), as a prototype
- **Context**: Someone who asks "what is ROS 2?" without a paper about it was told that the library does not cover it and was offered papers. That is too early: they first want to know what it is.
- **Decision**: In Auto mode, one web search through OpenRouter gives a short explanation with links, after the library was searched and had no answer. It is marked as not from the user's papers, and a button leads to the literature agent. It is a fixed step and not an agent.
- **Consequences**:
  * *Pros*: The explanation can be checked, because code keeps only links that the search returned. Answers from the library do not change, and the evaluation of Quick and Agent does not use the web.
  * *Cons*: It costs $0.0075, about ten times an answer from the library, and takes 4 to 14 seconds more. The question goes to a search company. A web page is a weaker source than a paper, and its text can try to instruct the model.
  * *Limits*: The user goes on with a button.
  * *Measured*: Four of four trial topics were explained with links, and two of two questions about the library were left alone. This is a check that it works, not a measure of quality.
- **Alternatives**: Google closed its search API to new customers and ends it on 1 January 2027. DuckDuckGo has no official API for search results. Explaining from the model's memory is free, but nobody could check it.

---

## ADR-022: A Short Memory That Completes the Question, Not the Answer

- **Status**: Accepted (December 2026)
- **Context**: Every message was read on its own. After "what is ROS 2?", the message "and the newest version?" could not be understood, and the user was asked to type the full question.
- **Decision**: Before a message is answered, one model call completes it from the last three turns of the chat (`api/src/follow-up.ts`). The completed question then takes the normal way. A completed question is kept with its answer, so the topic survives several short messages in a row.
- **Consequences**:
  * *Pros*: Every mode gets the memory without a change to its prompt. The user sees how the message was understood. An old answer cannot become a source, so a mistake in it is not repeated as a fact.
  * *Cons*: One more model call for each message after the first, about $0.00004. A wrong completion gives an answer to another question.
  * *Privacy*: The web search gets no word that only an answer about the papers holds. This check is strict and can also stop a harmless question.
  * *Measured*: 16 of 16 trial messages were right in two runs, after one mistake was fixed in the prompt. The trial set was used for that fix, so this shows that it works and not how often it fails.
- **Alternatives**: Giving the whole chat to the model that answers is simpler, but it could then answer from its own earlier words, without a page. A long memory over several chats is not needed for questions about papers.

---

## ADR-023: Split a Question Into One Search for Each Fact

- **Status**: Accepted for Quick, rejected for the agent (December 2026)
- **Context**: In 69 of 75 wrong or partial answers over all question sets, the needed text never reached the model. The search found about 95% of the facts for questions about one fact, and about 61% for questions about several. One vector for "the batch size of REALM, DPR and Fusion-in-Decoder" lies between the three papers.
- **Decision**: A small model call names up to four searches and the paper of each. Every search is reranked by itself, and they fill 10 places in turns together with the search for the whole question. An unusable reply is asked again once and then fails visibly.
- **Consequences**:
  * *Measured*: On 12 new questions with three facts each, the search found 33 of 36 facts instead of 25 with the same 10 passages. Quick was right 9 times, against 3 with one search and 3 with one search for 10 passages. On the 20 `library` questions that are split it was right 17 times instead of 13, and none got worse.
  * *Changed on 27 December 2026*: A search inside one paper no longer names that paper, and is always in English. The passages often do not repeat the name, so the reranker preferred others that do. On the 26 split questions with several facts (`parts` and `library`), Quick was right 25 times instead of 21, with old and new answers graded together. The prompt was tuned on these questions, so this is not a final measurement.
  * *Also changed on 27 December 2026*: One search is kept when it names a paper, and no longer dropped. The question "which beam width does the method behind Self-CRAG use" never found the passage in Self-RAG, and now does. On the 30 `library` questions about one fact, the search still finds 29.
  * *Cons*: One more model call for every question in a library of several papers, and more reranking when it splits: $0.0016 instead of $0.0008 per split question, and about one to three seconds.
  * *Limits*: 12 questions asked once, of the kind this was built for, written and graded by Claude. Lists over many papers need more than four searches and are not helped.
- **Alternatives**: The same splitting in the agent gave 21 of 24 with it and without it, so it was removed. It was faster (5.9 instead of 8.6 seconds), but that was not the goal. Keyword search next to vectors found 74% of the facts of questions with several facts instead of 70%, before the reranker. Searching inside the right paper found 85%.

---

## ADR-024: Plan First and Ask the User Before Big Steps

- **Status**: Accepted as a mode of its own, not measured yet (December 2026)
- **Context**: The agent opens a few papers and stops, so lists over many papers stay incomplete: 30 of 52 were complete with 50 papers. Checking every paper fixes the cause but costs more, and a web search sends words to another company. Both should be the user's choice.
- **Decision**: A planner writes all steps, code checks and runs them, and one reviewer may add searches once. Code asks for approval when a plan searches the web or checks more than 10 papers. Since 30 December 2026, many papers need approval only when OpenRouter answers, because another provider such as Coding Portal is not paid for each call. The user can change words, remove steps, run or cancel. An unclear question gets one question back.
- **Consequences**:
  * *Pros*: The steps, the price and the web words are visible before anything happens. Every paper is checked, and a failed check is named.
  * *Cons*: About $0.007 for a list over 20 papers and $0.012 with a web search, in a few trials. A plan cannot react to a surprise except in the one review. One more click for big questions.
  * *Limits*: Only tried by hand on a few questions. Auto does not choose it, because its prompt was measured without this mode.
- **Alternatives**: Approval inside the agent's loop (LangGraph `interrupt`) would ask in the middle of a run, without showing the rest, and needs a store for the state of the loop. A waiting plan is only a row in the chat. Letting the model decide when to ask would let text in a paper talk it out of asking.

---

## ADR-025: A Memory That Only the User Writes, Linked in the Graph

- **Status**: Accepted, tried by hand (December 2026)
- **Context**: A new chat knew nothing of older ones. The graph held what papers say, but not what the user read or concluded, so it could not say what to read next.
- **Decision**: The user writes notes under answers and marks papers as read. Postgres keeps them, and Neo4j gets a copy linked to papers and entities. The agent reads them with one tool that returns no sources.
- **Consequences**:
  * *Pros*: Conclusions carry over to new chats. The next papers come with the names that connect them. Saving costs no model call.
  * *Cons*: The user has to write. A note that uses other words than the graph is linked only to its papers. The copy is rebuilt for the whole library at every change, which is fine for notes written by hand.
  * *Limits*: In a few trials the agent used the tool only for questions about the user, and did not follow an instruction hidden in a note. The agent's scores were not measured again with this tool. The router chose right for all 49 trial questions, after its prompt was changed because of two of them.
- **Alternatives**: Letting a model save what seems important needs no work from the user, but it can store its own mistakes and text from a paper as if the user had said it. Giving old chats to the model has the same problem, and costs more with every chat. Notes only in Neo4j would be lost when the graph is rebuilt.

---

## ADR-026: The Agent Takes Over From Quick

- **Status**: Accepted (December 2026)
- **Context**: Auto had two paths for facts: Quick, with a fixed number of searches, and the agent. Its first search is the question itself, as in Quick, so it already did the same work. Two paths made the app harder to explain, and Quick could not recover when its first search missed.
- **Decision**: Remove the mode Quick. Auto sends every question about the papers to the agent and names the language of the answer for it. The agent is told to search again for each fact that no source states yet. Quick stays as the baseline of the evaluation.
- **Consequences**:
  * *Measured*: On 19 new questions asked twice (`EVAL_SET=fresh`), written before either answered and graded blind, the agent was right 38 of 38 times and Quick 36. The other two answers of Quick were partly right. The median was 12.6 and 11.1 seconds, and for one fact both took about 8. Auto still chose right for all 49 trial questions.
  * *Pros*: One path less. The agent recovers from a search that missed, as with the beam width of Self-RAG.
  * *Cons*: When the library has no answer, the agent needs about 36 seconds instead of 9. In a trial of Auto, an explanation from the web came after 28 to 59 seconds. A rule in the prompt to stop sooner did not help and was removed.
  * *Limits*: The difference is one question, so this shows that they are equal, not that the agent is better. A twentieth question was removed after the answers were read, because it was faulty: it asked which Wikipedia dump REALM used for SQuAD, and REALM does not use SQuAD. Both modes had two partly right answers on it, so with it the scores were 38 and 36 of 40. The answers came from another provider (`CHAT_BASE_URL`), so they cannot be compared with older ones. The questions have been read, so a new claim needs new ones.
- **Alternatives**: Quick as a tool of the agent repeats `search_papers`. Letting Quick hand over to the agent when it finds too little keeps both paths, and needs a reliable sign that a fact is missing.

---

## ADR-027: Remember Answers to the Same Question

- **Status**: Accepted, tried by hand (December 2026)
- **Context**: Every question was searched from nothing, also when it was answered a minute before in another chat. This hurt most for topics outside the library, which take the agent 25 to 60 seconds.
- **Decision**: Save each answer under a key of the question and the exact state of the papers, and show it again when the key matches. The user sees that it is an old answer and can search again.
- **Consequences**:
  * *Pros*: In a trial, the second time took 0.02 seconds instead of 23.5 and 12.2, and cost nothing. A changed library can never bring back an old answer, because no code has to remember to delete it.
  * *Cons*: The first time is as slow as before. The same question in other words is searched again. A wrong answer also comes back until the user searches again. After a change of a prompt, old answers stay until a paper changes.
- **Alternatives**: Matching questions by meaning would hit more often, but questions that differ in one name have almost the same vector and need different answers. Keeping answers in Neo4j adds nothing, because they are found by a key and not by their links. Skipping the agent when the first search scores low would also help the first time, but could send a question to the web that the papers answer. It has not been measured.

---

## ADR-028: Compare Things, Not Papers

- **Status**: Accepted, tried by hand (December 2026)
- **Context**: Compare gave every paper one reader and one column. It could not compare two methods of one paper: asked for CRAG and Self-CRAG, it compared CRAG with Self-RAG. Each reader worked alone, so cells of a row did not match. Scores were copied by a model from separate papers, and for CRAG and Self-RAG two of four winners were wrong, because variants and model sizes were mixed.
- **Decision**: Replace it. The question names two to five things, which can be papers. Aspects are chosen after reading and asked of all things at once. Code checks quotes and copies scores, only from one table that holds several of the things.
- **Consequences**:
  * *Pros*: One Compare for methods, variants and papers. For CRAG and Self-RAG all four scores and winners were right. A thing that the library lacks is named, not replaced.
  * *Cons*: Scores from separate papers are no longer lined up, so many comparisons have none. An answer takes one to two minutes.
  * *Limits*: Only tried on questions that were seen while it was built. A claim about accuracy needs new ones.
- **Alternatives**: The agent answered the same question in 40 seconds, but half right. Keeping the old Compare for whole papers would mean two pipelines for one word.

---

## ADR-029: Check Every Gap Against the Library

- **Status**: Accepted, tried by hand (December 2026)
- **Context**: Gaps listed what the authors of the chosen papers admit is missing. It never looked whether another paper had done it since, so for papers from 2020 to 2023 it presented problems that newer papers in the same library work on.
- **Decision**: Search each gap in all other papers of the library. A model names the work that was done and what it leaves missing, with a quote. Code checks the quote and decides whether the gap is open, partly done or done. Ideas are written last, only for what is left.
- **Consequences**:
  * *Pros*: For five older papers, the answer names CRAG and Self-RAG as work on unhelpful search results, and says what they leave missing. The answer before did not mention them. An idea no longer starts from a gap that is closed.
  * *Cons*: One more call for each gap and one for the ideas. One run each took 94 seconds before and 217 seconds after.
  * *Limits*: Tried twice on the same five papers, and the prompts were changed in between. No score says how often a gap is right. The library is the only place that is searched.
- **Alternatives**: Asking the model whether a gap is open invites an answer from its memory, without a source. Searching arXiv for every gap would find newer work, but it is slower and its abstracts rarely show what is left.

---

## ADR-030: Keep the PDF Files in S3

- **Status**: Accepted (December 2026)
- **Context**: The PDF files were in a folder next to the API. An API on another server, or a second one, would not have them.
- **Decision**: Keep them in S3, with the client that Bun has built in. RustFS runs in Docker for local use. A deployed app can use Cloudflare R2 or AWS S3 by changing the settings.
- **Consequences**:
  * *Pros*: The API no longer needs its own disk. No new dependency in the code. In a trial, 20 papers were copied and one was opened unchanged.
  * *Cons*: One more service has to run. Without it the API does not start, and a PDF cannot be opened, added or deleted.
  * *Limits*: Tried only with RustFS, not with R2 or AWS S3. The files in the old folder are copied and not removed.
- **Alternatives**: Files in Postgres would need no new service, but make the database and its backups large.

---

## ADR-031: Keep Results as Files That the User Edits and the AI Only Suggests

- **Status**: Accepted (December 2026)
- **Context**: A comparison or a list of gaps was lost in a chat, and a review could not be changed. Someone who writes a literature review needs to keep, change and combine these.
- **Decision**: A library is shown as a project with papers, chats and files. A file is Markdown with its sources, in Postgres. The user can edit it by hand, and such a part is marked. The AI can rewrite a marked part, but the result is a suggestion that the user accepts or refuses. Code refuses a new sentence without a source, or with a number that its source does not have.
- **Consequences**:
  * *Pros*: Every checked sentence keeps its link to a page, also after an edit or inside a review. The user sees which parts nobody checked.
  * *Cons*: The AI cannot rewrite a sentence that has no source, such as a summary line of a comparison, unless it finds a source for it.
  * *Limits*: Tried on a handful of edits with the real model, not measured. The checks do not show that a sentence says what its source says.
- **Alternatives**: Files in S3 would need a second place for sources and versions. Letting the AI change the text directly is faster, but a wrong change is easy to miss.

---

## ADR-032: Set the Providers in the App

- **Status**: Accepted (December 2026)
- **Context**: Changing the endpoint, key or model meant editing `.env` and restarting. That is hard for someone who only wants to use the app.
- **Decision**: A Settings window keeps two providers in Postgres: one that writes the answers, and one for everything else. They go before `.env` and are used from the next call on. Saving makes a small test call and shows what went wrong.
- **Consequences**:
  * *Pros*: The app can start without a key in `.env`. Mistakes show at once, not at the first question.
  * *Cons*: The keys are not encrypted in the database, as they are not in `.env`. The app has no login, so it must stay on the own computer.
  * *Limits*: The embedding model is not in Settings, because its vectors do not fit those of another model until every paper is read again.
- **Alternatives**: Writing to `.env` from the app would fail in Docker, where the file is not mounted. Encrypting the keys would need another key next to them.

---

## ADR-033: Switch the Knowledge Graph Off, and Add No Further Step to the Search

- **Status**: Accepted (December 2026). The graph was removed later, see ADR-036
- **Context**: A paper could be used only after its graph was made, which takes about seven or more model calls. With a slow provider these took 35 to 100 seconds each, and two uploads failed because one call got no answer in time. The measurements never showed that the graph gives better answers. Compare, Gaps and Review do not use it.
- **Decision**: `USE_GRAPH` is off by default. The code, the stored graphs and Neo4j stay, because the notes use Neo4j and the graph may return as a map for choosing papers. Two other ideas for better answers were tried and not added.
- **Consequences**:
  * *Pros*: A paper of 16 pages was ready in 8 seconds and one of 30 pages in 25. A slow model can no longer make an upload fail.
  * *Cons*: Papers added now have no names in the notes and no "read next" until they are indexed again with the graph.
  * *Limits*: Each of the two papers was timed once.
- **Alternatives**:
  * *Reading the passages next to each one that is found*: with one search for each fact, five passages held 33 of 36 facts. Adding their neighbors gave 34, and simply taking ten passages gave 35 with fewer words. For 44 `library` questions, neighbors added nothing.
  * *Checking the draft of the agent for open parts, as in Corrective RAG*: over 29 questions (`parts` and part of `library`, asked once, without the graph) the check never found a part to search for, and took 3 to 9 seconds each time. The agent already searches again by itself. All 12 answers of `parts` matched the key, read by Claude and by nobody else. These questions were used during development, so this is no score for new ones.

---

## ADR-034: Let the Agent Look Up on the Web What the Papers Lack

- **Status**: Accepted (December 2026)
- **Context**: "Why use RL, is Nav2 in ROS not enough?" is half about the papers. The agent answered the half about RL and said that Nav2 is not in the library. The web explainer of ADR-021 did not help, because it only starts when the papers answer nothing.
- **Decision**: The agent gets the tool `search_web`, in Auto and when chosen by hand. It returns pages as numbered sources next to the passages, and the answer says which part is from the web. The evaluation runs without it.
- **Consequences**:
  * *Pros*: One answer can join what the papers say with what they never mention, and both can be checked.
  * *Cons*: $0.007 for each search, at most two for one question. A web page is a weaker source than a paper.
  * *Privacy*: The agent has read the papers, so its own search words could hold text from them. Code therefore sends only words that the user typed, and adds one of four fixed phrases such as "strengths and limitations". This makes some searches less exact.
  * *Limits*: Tried with the real model on two questions, with stored passages in place of the library search: it used the web for the one about Nav2, and not for the one that the papers answer. How often it chooses wrongly has not been measured.
- **Alternatives**: Starting the web explainer for partial answers would need another model call to find the open part, and would write a second answer next to the first. A free search field would let text from the papers leave the app.

---

## ADR-035: Let the Agent Hand a Question over to a Plan

- **Status**: Accepted (December 2026)
- **Context**: "Which papers were tested on a real robot?" went to the agent, which searched until its limit and looked mostly inside one paper. Plan checked all five papers and answered in 46 seconds instead of 74. But Plan had to be chosen by hand, and the user cannot always know when.
- **Decision**: While the agent does its first search, a small model call decides whether a few searches could miss a part of the answer. If so, the agent stops and Plan answers. The prompt gives this reason and names no kinds of questions, so that the model does not look for those kinds only. A plan that uses the web or checks more than 10 papers still waits for the user.
- **Consequences**:
  * *Pros*: Works in Auto and Agent. An ordinary answer does not wait for the choice.
  * *Cons*: One more small call for each question, and one or two wasted calls of the agent before a plan starts.
  * *Limits*: Tried on one library of five papers. The author of the prompt also wrote the questions and what counts as right. The quality of the answers of Plan has not been measured.
- **Alternatives**: As a tool of the agent, it was right for none of six questions that need a plan, then one, then three after changes to the prompt, and for none of eight in a second trial: once the model is searching, it keeps searching. As a mode of Auto it would not work when Agent is chosen by hand.

---

## ADR-036: Remove the Knowledge Graph, and Keep a Table of Experiments Instead

- **Status**: Accepted (December 2026). Replaces ADR-033 for the graph, and the earlier decisions about Neo4j.
- **Context**: The graph was switched off because it was not shown to give better answers, and it took most of the time of indexing. Neo4j then only held a copy of the notes. What a research plan needs is simpler: which data, baselines and metrics the papers really used.
- **Decision**: Neo4j, the extraction of the graph and its tools are gone. A Postgres table holds one row for each experiment of a paper, with a quote and a page. The first use is the research plan, in which the user answers five questions with suggestions from the papers.
- **Consequences**:
  * *Pros*: One database less to run, and one kind of fact that can be checked against its page. A paper that tests a dataset is kept apart from one that only mentions it.
  * *Cons*: Questions that follow links between papers have no tool any more. The notes no longer suggest what to read next.
  * *Limits*: The table was tried on the sample papers and not measured. No claim is made that it improves answers in the chat, which does not use it.
- **Alternatives**: Keeping the graph switched off would leave a server and much code that nobody uses. The git tag `with-knowledge-graph` holds the last version with it.

---

## ADR-037: Give the Agent the Short Memory of LangGraph and a Graph Memory Like Graphiti

- **Status**: Accepted (December 2026). Changes ADR-022: the model that answers now sees the earlier turns.
- **Context**: "Make that shorter" could not work, because the agent never saw its earlier answer. What the user said about their work was forgotten in the next chat unless they wrote a note. The user wanted the usual kinds of memory and not a version of our own.
- **Decision**: Follow two known designs. Short memory is the messages of one chat in the state of the agent, as in LangGraph. Graph memory follows Graphiti: episodes, entities, and facts with the time in which they are true, found by meaning, by words and along the graph.
- **Consequences**:
  * *Pros*: A chat reads like a conversation, and a new chat knows the project of the user. A changed fact is not lost.
  * *Cons*: One more small model call for each message, in the background. The agent can now repeat its own earlier mistake: only the prompt tells it to look facts up again. A wrong fact stays until the user deletes it.
  * *Limits*: Tried with the real model on two short conversations. How often it misses a fact or notes a wrong one has not been measured.
- **Alternatives**: Graphiti itself is a Python library and needs a graph database such as Neo4j, which was removed in ADR-036. The graph of one user is small, so two Postgres tables hold it. The checkpointer of LangGraph would save each chat a second time, and would miss the answers of Plan, Compare and Review, which do not run in that graph.
