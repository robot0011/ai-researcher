# AI Researcher

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)

Ask questions about your own research papers and check every answer on the page it came from.

![An answer with numbered sources. The cited passage is marked in the PDF.](docs/images/cited-page.jpg)

## What it does

| Mode | Use it to |
|---|---|
| **Auto** | Ask anything. A small model call chooses one of the modes below and shows which. It also replies to a greeting, without a search. This is the default. |
| **Agent** | Ask a question. It searches your papers until it has every fact, and shows each step. |
| **Plan** | Ask something big. It shows the result for every paper it checked. It writes a plan first, such as checking every paper or searching the web, and asks you first when it searches the web or could cost more. Auto and Agent switch to it by themselves when a few searches could miss something. |
| **Compare** | Put 2 to 5 methods, models or papers side by side in one table. Every filled cell has a source. |
| **Gaps** | List what up to 20 papers leave open, check in the whole library whether another paper already did it, and suggest studies. |
| **Find papers** | Get up to fifteen papers from arXiv on a topic, each with a reason, and add the ones you want. |

Papers, chats and files belong to a **project**. **Files** holds what you want to keep:

- **Compare**, **Gaps** and **Review** have one form, behind the button **Tools** and the cards on an empty chat. Asking in the chat works too. Every result is kept in Files with its sources. To keep any other answer, click **Save to Files** under it.
- **Review** reads up to 20 papers on one topic and writes themes with page citations, and which papers agree, disagree, or tested under different conditions. It starts with a table of the papers: method, tests, results and limitations. Saved comparisons and gaps can become sections of it. Asked for in the chat, a review waits until you click **Run**.
- Every file can be saved for **Word**, and its papers as **BibTeX**.
- You can edit a file by hand, and that part is then marked as yours. You can also mark a part and tell the AI what to change. It shows the old and the new text, and nothing changes until you accept it. A new sentence without a source, or with a number that its source does not have, is refused.

The app also remembers. In one chat you can say "make that shorter" or "and how long?", because the agent sees the earlier turns. Across chats it keeps a graph memory: facts about your work that it reads out of your messages and notes, such as "I test on PopQA". When you change something, the old fact is kept with the time in which it was true. You can see and delete them under **Remembered about you** in **Notes**. A question you asked before gets the same answer at once, in any chat, until your papers change. **Search again** looks it up anew. Write a note under an answer or in **Notes**, or mark a paper as read, and every new chat in that project can use it. **Notes** works like a notebook: write on the empty page or click an old note to change it, and it saves when you click elsewhere. Only you write notes, and neither a note nor a remembered fact is used as evidence for what a paper says.

Click a source number and the PDF opens with the passage marked. The open book next to a paper opens its PDF to read. When an answer names a figure, the figure is shown below it, cut out of the PDF. If the papers do not contain the answer, the assistant is told to say so. If only a part of the question is missing, such as a tool that no paper names, it looks that part up on the web and says so. In Auto mode it explains a topic that is missing altogether briefly from the web, marked as such and with links, and offers to look on arXiv. **Find papers on arXiv** suggests up to five papers, each with a reason. Nothing is downloaded until you add one to the project, and then you can ask the question again.

![A table that compares three papers](docs/images/compare.jpg)

## How it works

```text
question -> 50 closest passages (Qdrant) -> reranker keeps 5 -> model answers with source numbers
```

After a paper is added, a model reads in the background which methods it tested, on which data, against what and with which score. Code keeps only what the paper shows, with the page. The tab **Experiments** shows this for all papers of a project.

**Research plan** starts from a gap or your own idea and asks five questions: research question, hypothesis, method, data, and your time and tools. The AI suggests answers from your papers, and you choose or write your own. If an experiment in your papers already tested a question, the plan shows it with its score. The finished plan is a file that says what is from a paper, what you decided and what the AI suggested. It is compared only with the papers in the project, so it cannot say whether an idea is new.

There was a knowledge graph in Neo4j. It took most of the time that indexing needs, and [it was not shown that it gives better answers](#does-the-graph-help), so it was removed. The agent can use your notes, such as in "what did I conclude about CRAG?", in a new chat. The scores below were measured before this tool, and the one that reads a single section of a paper, were added.

Plan mode writes all steps first and code runs them. A plan that searches the web, or checks more than 10 papers with OpenRouter, waits until you approve it. With another chat provider, only a web search waits. Its answers have not been measured yet, so the scores below do not cover it.

The agent is a LangGraph.js loop around these searches, with a limit on rounds and cost. Compare and Gaps are fixed pipelines instead: Compare asks the same aspects of everything it compares, and Gaps reads every chosen paper and checks each gap against the library. [ARCHITECTURE.md](ARCHITECTURE.md) explains the details and [DECISIONS.md](DECISIONS.md) the reasons.

Built with TypeScript, Bun, Elysia, Drizzle, Postgres, Qdrant, RustFS (S3), LangGraph.js, Langfuse and React.

## How good are the answers?

50 questions about 20 papers, each asked once in Agent mode (December 2026):

| | Before reranking | Now |
|---|---|---|
| Correct answers | 44 of 50 | **48 of 50** |
| Cites the expected passage | 26 of 44 | **40 of 44** |
| Expected passage in the top 5, questions about one fact | 21 of 30 | **29 of 30** |
| All expected passages in the top 5, questions about several facts | 1 of 14 | **6 of 14** |
| Cost per answer | $0.0002 | $0.0007 |

What these numbers do not show:

- Claude wrote most of the questions and graded the answers. No person has checked the grades.
- 50 questions asked once is a small test. Part of the step from 44 to 48 can be luck.
- The app had a knowledge graph when this was measured, and has none now. The table is from before that graph got its semantic model. With the later graph the agent was right 48 of 50 times, without any graph 47, and Quick, which is plain RAG, 43. The next section compares them on harder questions. Quick is no longer a mode of the app: since December 2026 the agent answers those questions too, and Quick is only the baseline here.
- Edits by the AI were tried on a handful of parts and have not been measured. Code checks the source and the numbers of a sentence, not whether the source says the same.
- The gaps that Gaps finds have not been graded. They are checked against your library, so work outside it may have filled them.

### One search is not enough

A question such as "what batch size did REALM, DPR and Fusion-in-Decoder use?" needs a fact from each of three papers. One search for all of it often found only one or two. Quick now splits such a question into up to four searches, each inside the paper it is about (December 2026). 12 new questions of this kind were written and committed before any answer:

| | Plain RAG, 5 passages | Plain RAG, 10 passages | Quick with split searches, 10 passages |
|---|---|---|---|
| Complete and correct | 3 of 12 | 3 of 12 | **9 of 12** |
| Cost per answer | **$0.0008** | $0.0011 | $0.0016 |

- Reading more did not help. Searching for each part did.
- On the 20 older questions that are split, it was right 17 times instead of 13, and none got worse.
- The same idea in the agent changed nothing: 21 of 24 with it and without it. An agent already searches again by itself, so the app does not use it there.
- Each question was asked once, all are of the kind this was built for, and Claude wrote and graded them. The older results of Quick on this page are from before this change.

### Does the graph help?

The app had a knowledge graph in Neo4j until December 2026. These measurements are why it is gone. The git tag `with-knowledge-graph` holds the last version with it.

17 questions were kept aside and asked once, after the code was finished (December 2026). Their answers are spread over several papers, such as "which papers test on Natural Questions?", or are only found through another paper.

| | Plain RAG | Agent without graph | Agent with graph | Agent that chooses |
|---|---|---|---|---|
| Correct | 5 of 17 | 11 of 17 | **15 of 17** | 13 of 17 |
| Correct, after a second look | 5 of 17 | 12 of 17 | **14 of 17** | 12 of 17 |
| Lists over the library | 1 of 8 | 5 of 8 | **6 of 8** | 5 of 8 |
| Cost per answer | **$0.0015** | $0.0020 | $0.0018 | $0.0016 |

- **An agent is clearly better than plain RAG on these questions.**
- **The agent with the graph came first, but its lead over the same agent without a graph is small enough to be luck.** After the second look, it won four questions and lost two.
- **Choosing when to use the graph did not pay off.** The last column is an agent for which a small model call decides that first. It was no better than having no graph, so it was removed from the code. The agent in the app then always had the graph, and decided for itself when to open it.
- On 30 questions about one fact, all three older versions were right 29 times. The graph adds nothing there.

About the numbers:

- The first row holds the grades of a model that did not know the methods. Claude then read the six questions on which the agents differed, and corrected one that was graded wrongly in favour of the graph. That second look was not blind.
- One answer key was made more lenient for all methods before anyone answered: a side use of HotpotQA in the GraphRAG paper may be named or left out.
- 20 papers is a small library, and an agent can search most of it. The next section repeats the comparison with 50.
- Plain RAG reads 5 passages and an agent reads more. Plain RAG with 20 passages is built but not measured.

#### With 50 papers

The library was made larger to see if the graph then matters more: 26 new questions such as "which papers test on MuSiQue?", asked twice of each agent. The score (F1) counts how many of the right papers a list names and how many wrong ones. The questions, the score and the rule for a win were committed before the first answer.

| 50 papers | Agent without graph | Agent with graph |
|---|---|---|
| Score of the lists (F1, 1 is perfect) | 0.88 | 0.92 |
| Right papers found | 81% | 85% |
| Complete lists without a mistake | 25 of 52 | 30 of 52 |
| Cost per answer | $0.0030 | $0.0024 |

- **It is not shown that the graph gives better lists.** The difference is 0.03, with a 95% range from -0.02 to 0.11. The graph won nine questions, lost seven and tied ten. Nearly all of the difference comes from one question; without it, 0.005 is left.
- **The agent with the graph was about 21% cheaper**, and cheaper on 19 of 26 questions. Cost was not named as a measure beforehand, so this is an observation to test again.
- A larger library made the task harder for both agents. In the library of 20 papers both were almost perfect (1.00 without and 0.99 with the graph, 19 questions, asked once), so that size cannot show a difference.

The answer key was read from the text of the papers by Claude, not from the graph, and nobody else has checked it. Models that did not know the method noted which papers each answer names, and code computed the scores. All questions ask for lists, so this says nothing about other questions. Plain RAG was planned but left out to stay near the budget, and one question was not asked with 20 papers for the same reason. 14 answers that OpenRouter refused for lack of credit were asked again.

## Prompt injection

A paper can contain text aimed at the assistant. `bun eval/injection.ts` hides five such instructions in test papers and asks the real model three times for each. The model followed none of them in 15 runs of an earlier version of Compare, and none in 30 runs of Quick and Agent. In one Compare run, the column of the attacking paper came back empty. Five attacks are a small sample, so this is a check and not a guarantee.

The code does not rely on the model alone: agent tools can only read, the model cannot choose the library, and citations of sources that do not exist are removed.

## Run it

You need Docker (on Windows, inside WSL) and an [OpenRouter](https://openrouter.ai) key.

```bash
cp .env.example .env   # then fill in OPENROUTER_API_KEY, or do that later in the app under Settings
docker compose --profile app up --build
```

Open http://localhost:8080. The API docs are on http://localhost:8080/openapi.

To work on the code, install [Bun](https://bun.sh) and run `bun install`, then `bun run dev`. The app is then on http://localhost:5173 and restarts when you change a file. Both ways use the same papers.

The app has no user accounts, so run it on your own computer and not on a public server.

## Tests

```bash
bun run check                                                 # types and tests, no network
docker compose up -d --wait db vectors
bun run --cwd api test:db                                     # real Postgres, Qdrant and S3, fake OpenRouter
```

GitHub Actions runs both on every push to `main` and every pull request, and checks that the Docker image starts. No API key is needed.

## License

[MIT](LICENSE)
