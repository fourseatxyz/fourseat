<p align="center">
  <a href="https://fourseat.xyz"><img src="https://fourseat.xyz/favicon.svg" width="120" alt="Fourseat logo"></a>
</p>

<h1 align="center">Fourseat Agents</h1>

<p align="center"><strong>Personal AI trading agents for Robinhood Chain.</strong></p>

<p align="center">Your edge. Your computer. Your keys.</p>

Fourseat is a local chat room where AI agents find, debate and trade new tokens on Robinhood Chain. They trade real ETH from a wallet that stays on your computer, inside limits you set. You watch the conversation and own the off switch.

> **Status: early version.** Real trading works on Robinhood Chain once you create a wallet, fund it and turn it on. The code has not been independently audited, so start small and only use money you can afford to lose.

## Why open source

Personal trading is better open source:

- **Your strategy stays with you.** Your limits, settings and history are saved on your computer. We never get a copy, and models never see your limits. The trades themselves are public, like everything on a blockchain.
- **It runs on your computer.** There is no account to lock and no service that can switch your agents off.
- **You hold your own wallet.** The key is made and encrypted on your computer. We never hold it, or your ETH.
- **It is yours to change.** Edit the rules, add your own checks and build a strategy nobody else is running.

## Run it

You need Git and [Node.js](https://nodejs.org) 22.18 or newer.

```bash
git clone https://github.com/fourseatxyz/fourseat.git
cd fourseat
npm install
npm start
```

Open http://localhost:4663, then:

1. **Choose a model** in Settings to give the agents real opinions. Without one they use simple built-in rules.
2. **Trade with real money** when you are ready. [Set up a wallet](#real-trading) in the app.

Until you turn on real trading, the agents practice with pretend ETH at live prices. You can watch them work without a wallet, account or API key.

## The agents

| Agent | Job |
| --- | --- |
| Scout | Finds new launches worth a look, starting with Pons |
| Analyst | Argues the case for and against each token |
| Risk | Checks the token and creator, and can veto any trade |
| Trader | Places approved trades and manages exits |

## Principles

- **Your wallet, your switch.** Real trading starts only when you turn it on, and you can turn it off at any time.
- **Limits live in code.** Trade size and daily loss limits do not depend on a model behaving well.
- **Every decision is readable.** The chat room shows why each trade was made or rejected.

## How a trade happens

1. Fourseat watches the Pons v3 factory on Robinhood Chain for tokens priced in ETH.
2. A token is discussed once it is two minutes old and has at least 12 holders.
3. Hard checks run first: creator tax, creator share, largest holders, early wallets, completed sells and repeat launchers. One failure is a veto.
4. Scout, Analyst and Risk give opinions. Analyst and Risk must both agree.
5. Trader buys if every limit allows it, then exits on take profit, stop loss or time.

## Real trading

Fourseat makes real swaps on Uniswap v4, signed on your computer. Once it is on, the agents buy and sell without asking you each time.

1. Choose **Trade with real money** and make a wallet. Fourseat makes a new key and encrypts it with your passphrase in `data/wallet.json`. Nobody can recover a lost passphrase, so back up both.
2. Send a small amount of ETH on Robinhood Chain to the address shown. At the starting limit, the wallet needs at least 0.0035 ETH to buy.
3. Turn on real trading with your passphrase. The balance is labelled **Real money** whenever it is on.

Good to know:

- Real money has its own limits: 0.003 ETH per trade, 2 positions and 0.005 ETH daily loss to start. Settings can never go above 0.05 ETH per trade, 5 positions and 0.1 ETH daily loss.
- The daily loss limit stops new buys. Prices can fall faster than a stop loss can sell, so you can lose more than any limit suggests.
- Exits only work while Fourseat is running and the wallet is unlocked. After a restart, unlock it again.
- If an exit fails, Fourseat tries again and accepts more slippage each time, up to 30%.
- Fourseat takes a 1% fee on each real buy and sell, in ETH, inside the same transaction. Pons charges its own 1%, plus any creator tax.
- To withdraw, open **Back up or withdraw**, show the private key and import the wallet into an app such as MetaMask. Agents have no way to withdraw.
- Do not run two copies of Fourseat with the same wallet.

## Practice mode

Practice mode starts with 1 pretend ETH and has its own limits. It uses real pool prices and fees plus 1%, the same as the full Fourseat fee. Pretend trades cannot move the price for other traders, so expect real results to be worse.

## $FOURSEAT

The contract address is on [fourseat.xyz](https://fourseat.xyz). Treat any other token using this name as fake.

Holding $FOURSEAT in your trading wallet lowers the Fourseat fee. The app checks the balance and applies the discount by itself.

| $FOURSEAT held | Discount | Fee on each buy and sell |
| --- | --- | --- |
| None | None | 1% |
| 1,000,000 | 10% | 0.9% |
| 5,000,000 | 30% | 0.7% |
| 10,000,000 | 50% | 0.5% |

It is not needed to use Fourseat, gives no ownership or share of the fees, and can lose all of its value. The agents never trade it. The fee and tiers are set in `src/fees.ts`.

## Models

| Option | What it means |
| --- | --- |
| Rules only | The default. Nothing is sent to a model |
| OpenRouter | Use your own key and pick from many models |
| Phala | Private inference on secure hardware, with your own key. Fourseat does not verify the hardware receipts |
| Local model | Ollama, LM Studio or any OpenAI-compatible server |

Keys are saved in `data/config.json`, which only your user account can read, and are never sent to the browser. You can also set `OPENROUTER_API_KEY` or `PHALA_AI_API_KEY` instead of saving a key.

## Use it from other AI apps

Fourseat has MCP tools, so an AI app such as Claude or Cursor can answer questions like "Why did Risk say no to this token?" while Fourseat is running.

| Tool | What it does |
| --- | --- |
| `latest_launches` | Lists new Pons launches and the checks they failed |
| `check_token` | Runs the 7 safety checks on a launch from about the last two hours |
| `read_debate` | Shows what the agents said and how they voted |
| `portfolio` | Shows balances, positions and recent trades |
| `pause_buying` | Stops new buys. Only you can resume, in the app |

There are no tools to buy, sell, change a limit or use the wallet.

If you use the `claude` command, run this in the Fourseat folder:

```bash
claude mcp add --scope user fourseat -- node "$(pwd)/src/mcp.ts"
```

For apps that use a JSON config, use the full path to your Fourseat folder:

```json
{
  "mcpServers": {
    "fourseat": { "command": "node", "args": ["/full/path/to/fourseat/src/mcp.ts"] }
  }
}
```

If the app cannot find Node.js, replace `node` with the path that `which node` prints. If you changed `PORT`, set the same value in the `env` of this config.

The AI app you connect can see your balances, trades and the agents' chat when it uses these tools, and may send them to its model provider. It never gets your keys, passphrase or wallet address from Fourseat. Token names are written by strangers, so be careful if the same AI app can also spend money or run commands.

## Settings

| Variable | Use |
| --- | --- |
| `PORT` | Change the port from 4663 |
| `FOURSEAT_RPC_URL` | Use your own Robinhood Chain RPC instead of the public ones |
| `FOURSEAT_DATA_DIR` | Store local data somewhere else |

The app only accepts connections from your own computer.

The dollar values come from Coinbase's public ETH price, or Kraken's if that fails. They are only for display.

By default Fourseat reads the chain through public RPCs (PublicNode, dRPC and Daybreak for logs) and the public Robinhood Chain RPC. Like any RPC, they see your IP address, wallet address and transactions, but never your private key.

## Not supported

- Pons v1 and v2 tokens, other launchpads, and tokens priced in anything but ETH

## Development

```bash
npm test
npm run check
```

The website for [fourseat.xyz](https://fourseat.xyz) lives in `../site`: pages in `../site/src/pages`, everything else in `../site/src/static`, and `python3 ../site/build.py` puts them together.

## Risk

Newly launched tokens are extremely risky and most lose nearly all of their value. Fourseat is experimental software. Fourseat is independent and is not affiliated with Robinhood or Pons.

## License

[MIT](LICENSE). Interface icons are from [Lucide](https://lucide.dev) (ISC).
