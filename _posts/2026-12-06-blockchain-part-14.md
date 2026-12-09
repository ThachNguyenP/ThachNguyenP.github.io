---
layout: post
title:  "354. Blockchain từ khái niệm tới thực hành (Bài 14: Dự án gây quỹ cộng đồng)."
date:   2026-12-06 14:13:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ethereum, Solidity, Javascript]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Bài này ghép mọi thứ của phần 2 thành một dự án hoàn chỉnh: một nền tảng **gây quỹ cộng đồng** kiểu Kickstarter, chạy trên Ethereum. Ta viết contract, test kỹ cả các trường hợp lỗi, deploy bằng script, rồi làm một trang web để người dùng kết nối ví, tạo chiến dịch và góp tiền.

Đây cũng là một ví dụ tốt về việc **khi nào blockchain có lý do để tồn tại**: người góp tiền không cần tin người tạo chiến dịch hay một công ty trung gian. Luật "không đủ mục tiêu thì trả lại tiền" được thực thi bằng code mà không ai, kể cả người viết code, can thiệp được.

#### Yêu cầu

- Ai cũng **tạo chiến dịch** được: tên, mục tiêu (số tiền), thời hạn (tối đa 90 ngày).
- Trong thời hạn, ai cũng **góp tiền** được, và **rút bớt** phần mình đã góp nếu đổi ý.
- Hết hạn, nếu **đủ mục tiêu**: người tạo **rút toàn bộ** tiền, đúng một lần.
- Hết hạn, nếu **không đủ**: mỗi người góp **lấy lại** đúng phần của mình.
- Tiền góp là token **DONG** của bài 11 (một ERC-20 6 decimals, mô phỏng stablecoin), để giá trị không biến động theo giá ETH.

![Vòng đời một chiến dịch: đang gây quỹ, hết hạn đủ mục tiêu thì người tạo rút tiền, không đủ thì người góp lấy lại]({{ site.baseurl }}/assets/images/post_354/vong-doi-chien-dich.svg)

#### Dự án

```bash
forge init crowdfund
cd crowdfund
rm src/Counter.sol test/Counter.t.sol script/Counter.s.sol
forge install OpenZeppelin/openzeppelin-contracts
```

Thêm vào `foundry.toml`, trong `[profile.default]`:

```toml
remappings = ["@openzeppelin/contracts/=lib/openzeppelin-contracts/contracts/"]
```

Copy `src/DongToken.sol` từ dự án `tokens` của bài 11 sang `src/`.

#### Contract Crowdfund

File `src/Crowdfund.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// Gây quỹ: đủ mục tiêu trước hạn thì người tạo rút tiền, không đủ thì ai góp người nấy lấy lại.
contract Crowdfund {
    using SafeERC20 for IERC20;

    struct Campaign {
        address creator;
        uint128 goal;
        uint128 pledged;
        uint64 endAt;
        bool claimed;
        string title;
    }

    uint256 public constant MAX_DURATION = 90 days;

    IERC20 public immutable token;
    uint256 public campaignCount;
    mapping(uint256 => Campaign) public campaigns;
    mapping(uint256 => mapping(address => uint256)) public pledgedBy;

    event Launched(uint256 indexed id, address indexed creator, string title, uint128 goal, uint64 endAt);
    event Pledged(uint256 indexed id, address indexed backer, uint256 amount);
    event Unpledged(uint256 indexed id, address indexed backer, uint256 amount);
    event Claimed(uint256 indexed id, uint256 amount);
    event Refunded(uint256 indexed id, address indexed backer, uint256 amount);

    error InvalidGoal();
    error InvalidDuration();
    error CampaignNotFound();
    error CampaignEnded();
    error CampaignNotEnded();
    error NotCreator();
    error GoalNotReached();
    error GoalReached();
    error AlreadyClaimed();
    error NothingToRefund();
    error InvalidAmount();

    constructor(IERC20 token_) {
        token = token_;
    }

    function launch(string calldata title, uint128 goal, uint64 duration) external returns (uint256 id) {
        if (goal == 0) revert InvalidGoal();
        if (duration == 0 || duration > MAX_DURATION) revert InvalidDuration();

        id = ++campaignCount;
        uint64 endAt = uint64(block.timestamp) + duration;
        campaigns[id] = Campaign(msg.sender, goal, 0, endAt, false, title);
        emit Launched(id, msg.sender, title, goal, endAt);
    }

    function pledge(uint256 id, uint128 amount) external {
        Campaign storage c = _get(id);
        if (block.timestamp >= c.endAt) revert CampaignEnded();
        if (amount == 0) revert InvalidAmount();

        c.pledged += amount;
        pledgedBy[id][msg.sender] += amount;
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit Pledged(id, msg.sender, amount);
    }

    function unpledge(uint256 id, uint128 amount) external {
        Campaign storage c = _get(id);
        if (block.timestamp >= c.endAt) revert CampaignEnded();
        if (amount == 0 || amount > pledgedBy[id][msg.sender]) revert InvalidAmount();

        c.pledged -= amount;
        pledgedBy[id][msg.sender] -= amount;
        token.safeTransfer(msg.sender, amount);
        emit Unpledged(id, msg.sender, amount);
    }

    function claim(uint256 id) external {
        Campaign storage c = _get(id);
        if (msg.sender != c.creator) revert NotCreator();
        if (block.timestamp < c.endAt) revert CampaignNotEnded();
        if (c.pledged < c.goal) revert GoalNotReached();
        if (c.claimed) revert AlreadyClaimed();

        c.claimed = true;
        token.safeTransfer(c.creator, c.pledged);
        emit Claimed(id, c.pledged);
    }

    function refund(uint256 id) external {
        Campaign storage c = _get(id);
        if (block.timestamp < c.endAt) revert CampaignNotEnded();
        if (c.pledged >= c.goal) revert GoalReached();

        uint256 amount = pledgedBy[id][msg.sender];
        if (amount == 0) revert NothingToRefund();

        pledgedBy[id][msg.sender] = 0;
        token.safeTransfer(msg.sender, amount);
        emit Refunded(id, msg.sender, amount);
    }

    function _get(uint256 id) private view returns (Campaign storage c) {
        c = campaigns[id];
        if (c.creator == address(0)) revert CampaignNotFound();
    }
}
```

Những quyết định thiết kế đáng chú ý:

**Đóng gói storage.** Các trường nhỏ hơn 32 byte đứng liền nhau được Solidity xếp chung một ô storage. `uint128 goal` và `uint128 pledged` vừa khít một ô, `uint64 endAt` và `bool claimed` chung một ô. `creator` (20 byte) không còn đủ chỗ để ghép với `goal` nên chiếm riêng một ô. Tính cả ô của chuỗi `title`, struct dùng 4 ô thay vì 6 nếu khai báo toàn `uint256`. Ghi storage đắt nhất (bài 9), nên sắp xếp trường là cách tối ưu gas đơn giản và hiệu quả. `uint128` chứa được tới khoảng 3,4 × 10^38, thừa cho mọi số tiền. Bài tập nhỏ: chuyển `creator` xuống ngay trước `endAt` để nó chung ô với `endAt` và `claimed`, tiết kiệm thêm một ô (nhớ sửa thứ tự trường trong test và trong ABI của trang web).

**`Campaign storage c`** là một **tham chiếu** tới dữ liệu trong storage. Sửa `c.pledged` là sửa thẳng trên chain. Nếu viết `Campaign memory c`, ta sửa một bản copy và mọi thay đổi biến mất khi hàm kết thúc, một lỗi rất khó nhận ra.

**Checks-Effects-Interactions** (bài 12) ở mọi hàm. Trong `claim`, `c.claimed = true` được đặt **trước** khi chuyển token. Trong `refund`, `pledgedBy` về 0 **trước** khi chuyển. Kể cả token có cơ chế gọi lại người nhận, kẻ gian cũng không rút được hai lần.

**`SafeERC20`**: `safeTransferFrom` và `safeTransfer` revert khi token trả về `false` hoặc không trả về gì, xử lý được cả những token không tuân thủ chuẩn hoàn toàn.

**`pledge` dùng `transferFrom`**: người góp phải `approve` cho contract trước (mô hình hai bước của bài 11). Trang web sẽ lo việc này.

**Kiểm tra tồn tại bằng `creator`**: mapping trả về struct toàn số 0 cho ID không tồn tại. Một chiến dịch thật luôn có `creator` khác 0, nên đó là dấu hiệu nhận biết. Thiếu kiểm tra này, ai đó có thể `pledge` vào chiến dịch số 999 chưa tồn tại, và tiền kẹt vĩnh viễn vì `endAt = 0` khiến không hàm nào xử lý đúng.

**Thời gian dùng `block.timestamp`**: validator có thể lệch nó vài giây, nhưng với thời hạn tính bằng ngày thì không đáng kể. Đừng dùng `block.timestamp` cho những việc cần chính xác tới giây.

#### Test

File `test/Crowdfund.t.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Crowdfund} from "../src/Crowdfund.sol";
import {DongToken} from "../src/DongToken.sol";

contract CrowdfundTest is Test {
    DongToken dong;
    Crowdfund fund;
    address creator = makeAddr("creator");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    uint128 constant GOAL = 1_000e6; // 1.000 DONG

    function setUp() public {
        dong = new DongToken(address(this));
        fund = new Crowdfund(dong);
        dong.mint(alice, 800e6);
        dong.mint(bob, 800e6);
        vm.prank(alice);
        dong.approve(address(fund), type(uint256).max);
        vm.prank(bob);
        dong.approve(address(fund), type(uint256).max);
    }

    function _launch() internal returns (uint256 id) {
        vm.prank(creator);
        id = fund.launch(unicode"Sửa thư viện trường làng", GOAL, 7 days);
    }

    function test_SuccessfulCampaign() public {
        uint256 id = _launch();
        vm.prank(alice);
        fund.pledge(id, 600e6);
        vm.prank(bob);
        fund.pledge(id, 500e6);

        vm.prank(creator);
        vm.expectRevert(Crowdfund.CampaignNotEnded.selector);
        fund.claim(id);

        vm.warp(block.timestamp + 7 days); // tua thời gian tới lúc hết hạn
        vm.prank(creator);
        fund.claim(id);

        assertEq(dong.balanceOf(creator), 1_100e6);
        vm.prank(alice);
        vm.expectRevert(Crowdfund.GoalReached.selector);
        fund.refund(id);
    }

    function test_FailedCampaignRefunds() public {
        uint256 id = _launch();
        vm.prank(alice);
        fund.pledge(id, 300e6);

        vm.warp(block.timestamp + 8 days);
        vm.prank(creator);
        vm.expectRevert(Crowdfund.GoalNotReached.selector);
        fund.claim(id);

        vm.prank(alice);
        fund.refund(id);
        assertEq(dong.balanceOf(alice), 800e6);

        vm.prank(alice);
        vm.expectRevert(Crowdfund.NothingToRefund.selector);
        fund.refund(id);
    }

    function test_Unpledge() public {
        uint256 id = _launch();
        vm.startPrank(alice);
        fund.pledge(id, 300e6);
        fund.unpledge(id, 100e6);
        vm.expectRevert(Crowdfund.InvalidAmount.selector);
        fund.unpledge(id, 201e6);
        vm.stopPrank();
        assertEq(dong.balanceOf(alice), 600e6);
        (,, uint128 pledged,,,) = fund.campaigns(id);
        assertEq(pledged, 200e6);
    }

    function test_RevertWhen_PledgeAfterEnd() public {
        uint256 id = _launch();
        vm.warp(block.timestamp + 7 days);
        vm.prank(alice);
        vm.expectRevert(Crowdfund.CampaignEnded.selector);
        fund.pledge(id, 1e6);
    }

    function test_RevertWhen_ClaimTwice() public {
        uint256 id = _launch();
        vm.prank(alice);
        fund.pledge(id, 800e6);
        vm.prank(bob);
        fund.pledge(id, 200e6);
        vm.warp(block.timestamp + 7 days);
        vm.startPrank(creator);
        fund.claim(id);
        vm.expectRevert(Crowdfund.AlreadyClaimed.selector);
        fund.claim(id);
        vm.stopPrank();
    }

    /// Fuzz: góp rồi rút bớt, tổng tiền trong contract luôn bằng tổng đã ghi sổ
    function testFuzz_PledgeUnpledge(uint128 a, uint128 b) public {
        a = uint128(bound(a, 1, 800e6));
        b = uint128(bound(b, 1, a));
        uint256 id = _launch();
        vm.startPrank(alice);
        fund.pledge(id, a);
        fund.unpledge(id, b);
        vm.stopPrank();
        assertEq(dong.balanceOf(address(fund)), a - b);
        assertEq(fund.pledgedBy(id, alice), a - b);
    }
}
```

`vm.warp` tua thời gian của chain giả lập, nên test "hết hạn sau 7 ngày" chạy trong vài mili giây. Mỗi test kiểm tra cả đường thành công **và** các cánh cửa phải đóng: rút trước hạn, rút hai lần, đòi lại tiền khi chiến dịch đã thành công, góp sau hạn. Trong smart contract, những test "điều này **không** được xảy ra" quan trọng ngang những test "điều này chạy đúng".

Trong fuzz test, `bound(a, 1, 800e6)` ép giá trị ngẫu nhiên vào khoảng hợp lệ, tốt hơn `vm.assume` vì không bỏ phí lần chạy nào.

```bash
forge test
```
```
Ran 6 tests for test/Crowdfund.t.sol:CrowdfundTest
[PASS] testFuzz_PledgeUnpledge(uint128,uint128) (runs: 256, μ: …, ~: …)
[PASS] test_FailedCampaignRefunds() (gas: …)
[PASS] test_RevertWhen_ClaimTwice() (gas: …)
[PASS] test_RevertWhen_PledgeAfterEnd() (gas: …)
[PASS] test_SuccessfulCampaign() (gas: …)
[PASS] test_Unpledge() (gas: …)
Suite result: ok. 6 passed; 0 failed; 0 skipped
```

#### Script deploy

Thay vì gõ từng lệnh `forge create`, viết script deploy bằng Solidity. File `script/Deploy.s.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {DongToken} from "../src/DongToken.sol";
import {Crowdfund} from "../src/Crowdfund.sol";

contract Deploy is Script {
    function run() external {
        vm.startBroadcast();
        DongToken dong = new DongToken(msg.sender);
        Crowdfund fund = new Crowdfund(dong);
        dong.mint(msg.sender, 1_000_000e6);
        vm.stopBroadcast();

        console.log("DongToken:", address(dong));
        console.log("Crowdfund:", address(fund));
    }
}
```

Mọi lời gọi giữa `vm.startBroadcast()` và `vm.stopBroadcast()` được ghi lại và gửi lên chain thành giao dịch thật, ký bằng tài khoản bạn truyền vào dòng lệnh. Bên trong script, `msg.sender` chính là tài khoản đó. Forge chạy thử toàn bộ script trên một bản mô phỏng trước, chỉ gửi giao dịch khi mô phỏng thành công.

Chạy `anvil` mới ở một terminal, rồi:

```bash
export RPC=http://127.0.0.1:8545
export ALICE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80

forge script script/Deploy.s.sol --rpc-url $RPC --private-key $ALICE_KEY --broadcast
```
```
== Logs ==
  DongToken: 0x5FbDB2315678afecb367f032d93F642f64180aa3
  Crowdfund: 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512
...
ONCHAIN EXECUTION COMPLETE & SUCCESSFUL.
```

Forge lưu chi tiết các giao dịch đã gửi trong thư mục `broadcast/`, tiện để tra lại địa chỉ contract sau này.

In thêm DONG cho tài khoản thứ hai của anvil (Bob), để thử góp tiền từ một người khác người tạo:

```bash
export TOKEN=0x5FbDB2315678afecb367f032d93F642f64180aa3
export BOB=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
cast send $TOKEN "mint(address,uint256)" $BOB 5000000000 --private-key $ALICE_KEY --rpc-url $RPC
```

#### Trang web

Một file HTML duy nhất, không cần công cụ build: viem được tải thẳng từ CDN `esm.sh` dưới dạng ES module. Tạo thư mục `web` ngoài dự án Foundry, file `web/index.html`:

```html
<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Gây quỹ cộng đồng</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; color: #22304a; }
    .card { border: 1px solid #d5d9e0; border-radius: 8px; padding: 1rem; margin: 1rem 0; }
    .bar { height: 8px; background: #eef0f3; border-radius: 4px; overflow: hidden; }
    .bar > div { height: 100%; background: #2f9e44; }
    input { padding: .4rem; margin-right: .3rem; }
    button { padding: .4rem .8rem; cursor: pointer; }
    #status { color: #5b6478; min-height: 1.5em; }
  </style>
</head>
<body>
  <h1>Gây quỹ cộng đồng</h1>
  <p><button id="connect">Kết nối ví</button> <span id="account"></span></p>
  <p id="status"></p>

  <form id="launch" class="card">
    <strong>Tạo chiến dịch</strong><br><br>
    <input name="title" placeholder="Tên chiến dịch" required>
    <input name="goal" type="number" min="1" placeholder="Mục tiêu (DONG)" required>
    <input name="days" type="number" min="1" max="90" value="7" required> ngày
    <button>Tạo</button>
  </form>

  <div id="campaigns"></div>

  <script type="module">
    import {
      createPublicClient, createWalletClient, custom, http, parseAbi, parseUnits, formatUnits,
    } from "https://esm.sh/viem@2";
    import { foundry } from "https://esm.sh/viem@2/chains";

    // Đổi 3 dòng này khi deploy lên mạng khác
    const CHAIN = foundry;
    const TOKEN = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
    const FUND = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";

    const fundAbi = parseAbi([
      "function campaignCount() view returns (uint256)",
      "function campaigns(uint256) view returns (address creator, uint128 goal, uint128 pledged, uint64 endAt, bool claimed, string title)",
      "function pledgedBy(uint256, address) view returns (uint256)",
      "function launch(string title, uint128 goal, uint64 duration) returns (uint256)",
      "function pledge(uint256 id, uint128 amount)",
      "function claim(uint256 id)",
      "function refund(uint256 id)",
      "error CampaignEnded()", "error CampaignNotEnded()", "error GoalNotReached()",
      "error GoalReached()", "error AlreadyClaimed()", "error NothingToRefund()",
      "error InvalidAmount()", "error InvalidGoal()", "error InvalidDuration()", "error NotCreator()",
    ]);
    const tokenAbi = parseAbi([
      "function allowance(address owner, address spender) view returns (uint256)",
      "function approve(address spender, uint256 amount) returns (bool)",
      "function balanceOf(address) view returns (uint256)",
      "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
    ]);

    const publicClient = createPublicClient({ chain: CHAIN, transport: http() });
    let walletClient, account;
    const $ = (id) => document.getElementById(id);
    const status = (text) => ($("status").textContent = text);
    const dong = (n) => Number(formatUnits(n, 6)).toLocaleString("vi-VN") + " DONG";

    $("connect").onclick = () => run(async () => {
      if (!window.ethereum) throw new Error("Chưa có ví. Hãy cài MetaMask.");
      walletClient = createWalletClient({ chain: CHAIN, transport: custom(window.ethereum) });
      [account] = await walletClient.requestAddresses();
      if ((await walletClient.getChainId()) !== CHAIN.id) {
        try { await walletClient.switchChain({ id: CHAIN.id }); }
        catch { await walletClient.addChain({ chain: CHAIN }); } // ví chưa biết mạng này
      }
    });

    // Mô phỏng trước để bắt lỗi revert, rồi mới ký và gửi
    async function send(address, abi, functionName, args) {
      if (!account) throw new Error("Hãy kết nối ví trước");
      const { request } = await publicClient.simulateContract({ account, address, abi, functionName, args });
      status(`Chờ ký ${functionName}…`);
      const hash = await walletClient.writeContract(request);
      status(`Đã gửi ${hash.slice(0, 10)}…, chờ vào block`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      status(`${functionName}: ${receipt.status === "success" ? "thành công" : "thất bại"}`);
    }

    async function run(task) {
      try { await task(); await render(); }
      catch (e) { status(e.shortMessage ?? e.message); }
    }

    $("launch").onsubmit = (event) => {
      event.preventDefault();
      const f = new FormData(event.target);
      run(() => send(FUND, fundAbi, "launch", [
        f.get("title"), parseUnits(f.get("goal"), 6), BigInt(f.get("days")) * 86400n,
      ]));
    };

    async function pledge(id, amountText) {
      const amount = parseUnits(amountText, 6);
      const allowance = await publicClient.readContract({
        address: TOKEN, abi: tokenAbi, functionName: "allowance", args: [account, FUND],
      });
      if (allowance < amount) await send(TOKEN, tokenAbi, "approve", [FUND, amount]);
      await send(FUND, fundAbi, "pledge", [id, amount]);
    }

    async function render() {
      if (account) {
        const balance = await publicClient.readContract({
          address: TOKEN, abi: tokenAbi, functionName: "balanceOf", args: [account],
        });
        $("account").textContent = `${account.slice(0, 6)}…${account.slice(-4)} · ${dong(balance)}`;
      }
      const count = await publicClient.readContract({ address: FUND, abi: fundAbi, functionName: "campaignCount" });
      const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(count) - BigInt(i));
      const list = await Promise.all(ids.map((id) =>
        publicClient.readContract({ address: FUND, abi: fundAbi, functionName: "campaigns", args: [id] })));
      const now = (await publicClient.getBlock()).timestamp;

      $("campaigns").replaceChildren(...list.map(([creator, goal, pledged, endAt, claimed, title], i) => {
        const id = ids[i];
        const card = document.createElement("div");
        card.className = "card";
        const percent = Math.min(100, Number((pledged * 100n) / goal));
        const ended = now >= endAt;
        const h = document.createElement("strong");
        h.textContent = `#${id} ${title}`; // textContent: không chèn HTML từ dữ liệu on-chain
        const info = document.createElement("p");
        info.textContent = `${dong(pledged)} / ${dong(goal)} · ` + (ended
          ? (pledged >= goal ? (claimed ? "đã rút" : "thành công") : "không đạt")
          : `còn ${Math.ceil(Number(endAt - now) / 3600)} giờ`);
        const bar = document.createElement("div");
        bar.className = "bar";
        bar.innerHTML = `<div style="width:${percent}%"></div>`;
        card.append(h, info, bar);

        const actions = document.createElement("p");
        if (!ended) {
          const input = Object.assign(document.createElement("input"), { type: "number", min: "1", placeholder: "Số DONG" });
          const btn = Object.assign(document.createElement("button"), { textContent: "Góp" });
          btn.onclick = () => run(() => pledge(id, input.value));
          actions.append(input, btn);
        } else if (pledged >= goal && !claimed) {
          const btn = Object.assign(document.createElement("button"), { textContent: "Rút tiền (người tạo)" });
          btn.onclick = () => run(() => send(FUND, fundAbi, "claim", [id]));
          actions.append(btn);
        } else if (pledged < goal) {
          const btn = Object.assign(document.createElement("button"), { textContent: "Lấy lại tiền đã góp" });
          btn.onclick = () => run(() => send(FUND, fundAbi, "refund", [id]));
          actions.append(btn);
        }
        card.append(actions);
        return card;
      }));
    }

    render().catch((e) => status("Không đọc được dữ liệu: " + e.message));
  </script>
</body>
</html>
```

Những điểm đáng chú ý trong code giao diện:

- **Đọc không cần ví.** `render()` dùng public client nối thẳng tới RPC, nên ai mở trang cũng xem được danh sách chiến dịch, kể cả chưa cài ví. Chỉ khi ghi mới cần ví.
- **`send()`** là khuôn mẫu bốn bước của bài 13: mô phỏng, ký, chờ receipt, báo trạng thái. Nhờ khai báo đủ `error` trong ABI, khi mô phỏng thất bại người dùng thấy ngay tên lỗi (như `CampaignEnded`) mà không mất phí.
- **`pledge()`** kiểm tra `allowance` trước. Chưa đủ hạn mức thì gửi `approve` (ví hiện popup lần 1), rồi mới `pledge` (popup lần 2). Lần góp sau trong hạn mức thì chỉ còn một popup. Ở đây ta approve **đúng số tiền cần**, không approve vô hạn (bài 11).
- **Thời gian lấy từ block**, không lấy từ đồng hồ máy người dùng, để trạng thái "đã hết hạn" trên giao diện khớp với cách contract hiểu.
- **`textContent` thay vì `innerHTML`** cho tên chiến dịch. Tên chiến dịch do bất kỳ ai ghi lên chain. Chèn nó bằng `innerHTML` là mở cửa cho XSS: ai đó đặt tên chiến dịch là một đoạn `<script>` hay `<img onerror=…>` và chạy code trên trình duyệt của mọi người xem trang. **Dữ liệu on-chain là dữ liệu do người dùng nhập**, phải xử lý như vậy.

ES module không chạy được khi mở file trực tiếp (`file://`), cần một web server bất kỳ:

```bash
cd web
python3 -m http.server 8000
```

Mở `http://localhost:8000`. Danh sách chiến dịch (đang trống) hiện ra ngay, chưa cần ví.

#### Kết nối MetaMask với anvil

Để thử luồng ghi, cần một ví trong trình duyệt trỏ tới chain local:

1. Cài tiện ích MetaMask. **Nên dùng một profile trình duyệt riêng** cho việc phát triển, không trộn với ví chứa tiền thật.
2. Thêm mạng thủ công: tên `Anvil`, RPC URL `http://127.0.0.1:8545`, Chain ID `31337`, ký hiệu `ETH`.
3. Nhập tài khoản bằng khóa bí mật của Bob trên anvil: `0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d`. Đây là khóa thử nghiệm công khai, chỉ dùng trên mạng local.

Bấm **Kết nối ví**, chọn tài khoản Bob. Dòng bên cạnh nút hiện số dư 5.000 DONG. Tạo một chiến dịch "Sửa thư viện trường làng", mục tiêu 1.000 DONG, 7 ngày: MetaMask hiện popup, xác nhận, chiến dịch xuất hiện với thanh tiến độ trống. Góp 1.200 DONG: MetaMask hỏi hai lần (approve, rồi pledge), thanh tiến độ đầy.

Thời hạn 7 ngày thì không ai muốn chờ. Anvil cho phép tua thời gian:

```bash
cast rpc evm_increaseTime 604800 --rpc-url $RPC   # 7 ngày, tính bằng giây
cast rpc evm_mine --rpc-url $RPC                  # tạo block mới để thời gian mới có hiệu lực
```

Tải lại trang, kết nối ví lại. Chiến dịch chuyển sang "thành công", nút **Rút tiền (người tạo)** xuất hiện. Bấm, xác nhận, số dư DONG của Bob trở lại 5.000 và chiến dịch hiện "đã rút". Bob vừa là người tạo vừa là người góp, nên tiền đi một vòng về chỗ cũ. Thử thêm với hai tài khoản MetaMask khác nhau (nhập thêm khóa của tài khoản #0 là Alice) để thấy rõ tiền đi từ người góp sang người tạo, và thử một chiến dịch không đạt mục tiêu để dùng nút **Lấy lại tiền đã góp**.

Nếu khởi động lại anvil trong lúc MetaMask vẫn mở, giao dịch tiếp theo có thể báo lỗi nonce, vì MetaMask nhớ nonce của chain cũ. Vào phần cài đặt nâng cao của MetaMask, chọn xóa dữ liệu hoạt động của tài khoản (clear activity tab data) là xong.

#### Lên testnet Sepolia

Khi đã chạy ổn trên máy, đưa lên Sepolia để người khác cùng thử:

1. Tạo một ví **chỉ dùng cho testnet**, lấy ETH Sepolia từ faucet (bài 9).
2. Lấy một RPC URL cho Sepolia từ Alchemy, Infura hay nhà cung cấp khác (đều có gói miễn phí).
3. Lưu khóa vào kho khóa mã hóa của Foundry thay vì để trong biến môi trường hay lịch sử shell:

```bash
cast wallet import deployer --interactive
```

Lệnh hỏi khóa bí mật và một mật khẩu, lưu khóa đã mã hóa trong `~/.foundry/keystores/deployer`.

4. Deploy, và **xác minh mã nguồn** trên Etherscan (cần API key miễn phí của Etherscan) để ai cũng đọc được code contract trên trang Etherscan:

```bash
forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC_URL --account deployer \
  --broadcast --verify --etherscan-api-key $ETHERSCAN_API_KEY
```

5. Trong `web/index.html`, đổi `foundry` thành `sepolia` (cả dòng `import` lẫn `const CHAIN`), cập nhật hai địa chỉ contract từ log deploy, và truyền RPC URL của bạn vào `http(...)`, vì RPC công khai mặc định của viem giới hạn tốc độ khá chặt.
6. Đưa trang lên bất kỳ hosting tĩnh nào (GitHub Pages, Netlify, Cloudflare Pages).

Xác minh mã nguồn đặc biệt quan trọng với dự án thật: người góp tiền có thể tự đọc code và thấy luật "không đủ mục tiêu thì được hoàn tiền" thực sự nằm trong đó. Đó chính là "không cần tin, chỉ cần kiểm tra" của blockchain.

#### Hướng mở rộng

Dự án đủ nhỏ để đọc hết trong một buổi, nhưng còn nhiều chỗ để phát triển thêm, mỗi chỗ là một bài tập tốt:

- **Hủy chiến dịch** trước khi bắt đầu nhận tiền, hoặc cho phép người tạo kết thúc sớm khi đã đủ mục tiêu.
- **Hiển thị lịch sử góp tiền** bằng event `Pledged` (bài 13), thay vì chỉ có tổng.
- **Gộp approve và pledge** thành một chữ ký bằng `permit` (EIP-2612, bài 11).
- **Giải ngân theo cột mốc**: người góp bỏ phiếu để mở từng phần tiền, giảm rủi ro người tạo nhận tiền rồi biến mất. Code đảm bảo luật gây quỹ, nhưng không đảm bảo người tạo sẽ làm điều họ hứa ngoài đời. Đó là giới hạn của mọi hệ thống on-chain.
- **Viết lại giao diện bằng React và wagmi** cho dự án lớn hơn.

#### Tóm tắt

- Một dApp hoàn chỉnh gồm contract có test, script deploy, và giao diện dùng ví của người dùng.
- Thiết kế contract: đóng gói storage, dùng tham chiếu `storage`, CEI, `SafeERC20`, kiểm tra tồn tại.
- Test cả những điều không được phép xảy ra. `vm.warp` để test logic theo thời gian.
- Giao diện: đọc không cần ví, ghi thì mô phỏng trước, approve đúng số tiền, coi dữ liệu on-chain là đầu vào không tin cậy.
- Khóa deploy để trong kho khóa mã hóa, xác minh mã nguồn trên Etherscan.

Bài cuối cùng nhìn ra ngoài phòng thí nghiệm: blockchain giải quyết những vấn đề gì ngoài đời thực, các giới hạn của nó được khắc phục thế nào (Layer 2, cầu nối, oracle), và cách quyết định dự án của bạn có nên dùng blockchain hay không.
