---
layout: post
title:  "351. Blockchain từ khái niệm tới thực hành (Bài 11: Token ERC-20 và NFT ERC-721)."
date:   2026-12-06 14:10:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ethereum, Solidity]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
USDT, USDC, UNI, các loại "coin" của hàng nghìn dự án, vé sự kiện, vật phẩm game, chứng chỉ số: phần lớn chúng không phải blockchain riêng mà là **token**, tức một smart contract trên Ethereum (hoặc chain tương thích EVM). Bài này viết một token ERC-20 bằng tay để thấy bên trong nó đơn giản đến mức nào, rồi dùng thư viện OpenZeppelin để làm một token tiền tệ và một vé concert dạng NFT.

#### Token là gì

Ở bài 6, sổ cái của blockchain mini là một bảng `địa chỉ → số dư`. Một token chính là **bảng đó, đặt trong một contract**:

```solidity
mapping(address => uint256) public balanceOf;
```

Chuyển token là gọi một hàm của contract để sửa bảng đó. Không có đồng tiền nào "di chuyển": ETH của bạn nằm trong trạng thái Ethereum, còn USDC của bạn là một dòng trong storage của contract USDC.

Có hai loại chính:

- **Fungible** (có thể thay thế): mọi đơn vị như nhau, như tiền. 1 USDC của tôi và 1 USDC của bạn không khác gì nhau. Chuẩn **ERC-20**.
- **Non-fungible** (không thể thay thế): mỗi đơn vị là duy nhất, có ID riêng. Vé ghế A12 khác vé ghế B5. Chuẩn **ERC-721**, gọi là **NFT**.

"ERC" (Ethereum Request for Comments) là các chuẩn do cộng đồng đề xuất. Nhờ chuẩn chung, một ví, một sàn, một ứng dụng hỗ trợ được **mọi** token mà không cần biết trước chúng.

#### ERC-20: sáu hàm và hai event

Chuẩn ERC-20 yêu cầu:

| Hàm | Tác dụng |
|---|---|
| `totalSupply()` | Tổng số token đang tồn tại |
| `balanceOf(owner)` | Số dư của một địa chỉ |
| `transfer(to, amount)` | Chuyển token của mình cho người khác |
| `approve(spender, amount)` | Cho phép `spender` tiêu tối đa `amount` token của mình |
| `allowance(owner, spender)` | Hạn mức `spender` còn được tiêu của `owner` |
| `transferFrom(from, to, amount)` | `spender` chuyển token của `from` đi, trong hạn mức |

Và hai event `Transfer`, `Approval`. Thêm ba hàm tùy chọn để hiển thị: `name()`, `symbol()`, `decimals()`.

**`decimals`** giải quyết việc EVM không có số thực. Token lưu số nguyên, `decimals` cho biết dấu phẩy nằm ở đâu khi hiển thị. Token 18 decimals (như ETH) lưu `1500000000000000000` để biểu diễn 1,5. USDC dùng 6 decimals: 1,5 USDC lưu là `1500000`. Nhầm decimals là lỗi kinh điển: chuyển nhầm 10^12 lần số tiền.

#### Vì sao cần approve

`transfer` đủ để người dùng chuyển tiền cho nhau. Nhưng khi muốn **contract nhận token của bạn** (gửi vào sàn phi tập trung, góp vào quỹ, trả tiền mua NFT), có một vấn đề: nếu bạn `transfer` token thẳng vào contract đó, contract **không hề biết** nó vừa nhận tiền. Contract token cập nhật bảng số dư, nhưng không gọi hàm nào của contract nhận.

Giải pháp là mô hình hai bước **approve rồi transferFrom**:

1. Bạn gọi `token.approve(quỹ, 100)`: "cho phép contract quỹ lấy tối đa 100 token của tôi".
2. Bạn gọi `quỹ.gópTiền(100)`. Bên trong, contract quỹ gọi `token.transferFrom(bạn, quỹ, 100)` để **tự kéo** tiền về, rồi ghi sổ.

Đó là lý do khi dùng các ứng dụng DeFi, ví thường bắt bạn ký **hai giao dịch**: một "Approve", một cho hành động chính. Bài 14 sẽ làm đúng luồng này.

Lưu ý bảo mật: nhiều ứng dụng xin approve **vô hạn** (`2^256 - 1`) để không phải hỏi lại. Nếu contract đó sau này bị hack, kẻ gian rút được toàn bộ token bạn đã approve. Thỉnh thoảng nên kiểm tra và thu hồi các approve cũ bằng các công cụ như revoke.cash.

#### Viết ERC-20 bằng tay

Tạo dự án mới:

```bash
forge init tokens
cd tokens
rm src/Counter.sol test/Counter.t.sol script/Counter.s.sol
```

File `src/SimpleToken.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// ERC-20 tối giản, viết tay để hiểu chuẩn. Dùng thật thì dùng OpenZeppelin.
contract SimpleToken {
    string public name = "Simple Token";
    string public symbol = "SIM";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(uint256 initialSupply) {
        totalSupply = initialSupply;
        balanceOf[msg.sender] = initialSupply;
        emit Transfer(address(0), msg.sender, initialSupply);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        allowance[from][msg.sender] -= value; // không đủ hạn mức thì phép trừ tự revert
        _transfer(from, to, value);
        return true;
    }

    function _transfer(address from, address to, uint256 value) internal {
        require(to != address(0), "transfer to zero address");
        balanceOf[from] -= value; // không đủ số dư thì revert
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }
}
```

Chưa tới 50 dòng. Vài chi tiết:

- `allowance` là mapping lồng: `allowance[chủ][người_được_phép]`.
- Không có dòng `require(balance >= value)` nào. Từ Solidity 0.8, `balanceOf[from] -= value` tự revert nếu kết quả âm. Code ngắn hơn, nhưng thông báo lỗi là "panic: arithmetic underflow" chứ không rõ ràng.
- Token mới tạo được phát event `Transfer` **từ địa chỉ 0**. Quy ước này cho các ứng dụng biết đây là tiền mới được in ra (mint). Chuyển **tới** địa chỉ 0 là đốt (burn).

Test, file `test/SimpleToken.t.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SimpleToken} from "../src/SimpleToken.sol";

contract SimpleTokenTest is Test {
    SimpleToken token;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address shop = makeAddr("shop");

    function setUp() public {
        token = new SimpleToken(1_000e18);
        token.transfer(alice, 100e18);
    }

    function test_Transfer() public {
        vm.prank(alice);
        token.transfer(bob, 30e18);
        assertEq(token.balanceOf(alice), 70e18);
        assertEq(token.balanceOf(bob), 30e18);
    }

    function test_RevertWhen_NotEnoughBalance() public {
        vm.prank(alice);
        vm.expectRevert(); // panic 0x11: tràn số khi trừ
        token.transfer(bob, 101e18);
    }

    function test_ApproveThenTransferFrom() public {
        vm.prank(alice);
        token.approve(shop, 50e18);

        vm.prank(shop);
        token.transferFrom(alice, shop, 20e18);

        assertEq(token.balanceOf(shop), 20e18);
        assertEq(token.allowance(alice, shop), 30e18);

        vm.prank(shop);
        vm.expectRevert();
        token.transferFrom(alice, shop, 31e18);
    }
}
```

`1_000e18` là cách viết 1000 × 10^18 trong Solidity, tức 1000 token 18 decimals. Dấu `_` chỉ để dễ đọc.

#### Dùng OpenZeppelin

Token tự viết dùng để học. Trong thực tế, dùng **OpenZeppelin Contracts**: thư viện được kiểm toán kỹ, dùng trong phần lớn contract trên Ethereum. Cài vào dự án:

```bash
forge install OpenZeppelin/openzeppelin-contracts
```

Thêm vào `foundry.toml`, trong phần `[profile.default]`, để `import "@openzeppelin/contracts/…"` trỏ đúng thư mục:

```toml
remappings = ["@openzeppelin/contracts/=lib/openzeppelin-contracts/contracts/"]
```

Một token tiền tệ thử nghiệm, 6 decimals như USDC, chỉ chủ sở hữu được in thêm. File `src/DongToken.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// Token thử nghiệm 6 chữ số thập phân (giống USDC). Chỉ chủ sở hữu được in thêm.
contract DongToken is ERC20, Ownable {
    constructor(address initialOwner) ERC20("Dong Token", "DONG") Ownable(initialOwner) {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
```

Toàn bộ logic ERC-20 đến từ `is ERC20` (kế thừa). `Ownable` cung cấp `owner()`, modifier `onlyOwner`, và hàm chuyển quyền sở hữu. Ta chỉ ghi đè `decimals` và thêm `mint`.

Token này sẽ được dùng lại ở bài 13 và 14. Nó cũng là hình mẫu đơn giản của **stablecoin** có người phát hành: USDC về bản chất là một ERC-20 mà công ty Circle được quyền mint khi nhận được đô la thật và burn khi trả lại đô la. Khác biệt nằm ở phần pháp lý và kiểm toán dự trữ ngoài đời, không ở code.

#### ERC-721: NFT

NFT thay bảng "địa chỉ → số dư" bằng bảng "**ID → chủ sở hữu**":

| Hàm | Tác dụng |
|---|---|
| `ownerOf(tokenId)` | Ai đang giữ token này |
| `balanceOf(owner)` | Một địa chỉ có bao nhiêu NFT của bộ này |
| `transferFrom(from, to, tokenId)` | Chuyển một NFT |
| `safeTransferFrom(…)` | Như trên, nhưng nếu người nhận là contract thì kiểm tra nó có biết nhận NFT không, tránh NFT bị kẹt vĩnh viễn |
| `approve(to, tokenId)` | Cho phép người khác chuyển một NFT cụ thể |
| `setApprovalForAll(operator, bool)` | Cho phép một bên (thường là chợ NFT) chuyển mọi NFT của bộ này |
| `tokenURI(tokenId)` | Đường dẫn tới **metadata** của NFT |

Một hiểu lầm phổ biến: hình ảnh của NFT **không nằm trên blockchain**. Lưu ảnh trên chain quá đắt. Chain chỉ lưu ID và chủ sở hữu. `tokenURI` trả về một URL, URL đó trả về JSON:

```json
{
  "name": "Vé #1 - Đêm nhạc Trịnh",
  "description": "Ghế A12, 20h ngày 31/12",
  "image": "ipfs://bafybei…/ve-1.png",
  "attributes": [{ "trait_type": "Khu", "value": "A" }]
}
```

Nếu URL trỏ về server của một công ty và công ty đó đóng cửa, NFT chỉ còn là một con số. Vì vậy nhiều dự án lưu metadata và ảnh trên **IPFS**, mạng lưu trữ phân tán nơi file được định danh bằng hash nội dung của nó (lại là hash, bài 2).

#### Vé concert dạng NFT

Một ví dụ thực tế hơn hình ảnh khỉ: vé sự kiện. Giới hạn số vé, giá cố định, vé chuyển nhượng được (bán lại cho bạn bè), ban tổ chức soát vé ở cổng. File `src/ConcertTicket.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// Vé concert dạng NFT: giới hạn số vé, giá cố định, ban tổ chức soát vé.
contract ConcertTicket is ERC721, Ownable {
    uint256 public constant MAX_SUPPLY = 500;
    uint256 public constant PRICE = 0.01 ether;

    uint256 public nextId = 1;
    mapping(uint256 => bool) public checkedIn;
    string private baseTokenURI;

    event CheckedIn(uint256 indexed tokenId, address indexed holder);

    error SoldOut();
    error WrongPrice();
    error AlreadyCheckedIn();
    error TransferFailed();

    constructor(string memory baseURI) ERC721("Concert Ticket", "TIX") Ownable(msg.sender) {
        baseTokenURI = baseURI;
    }

    function buy() external payable returns (uint256 tokenId) {
        if (nextId > MAX_SUPPLY) revert SoldOut();
        if (msg.value != PRICE) revert WrongPrice();
        tokenId = nextId++;
        _safeMint(msg.sender, tokenId);
    }

    /// Ban tổ chức đánh dấu vé đã vào cổng; vé đã dùng vẫn chuyển nhượng được nhưng không vào lại được.
    function checkIn(uint256 tokenId) external onlyOwner {
        address holder = _requireOwned(tokenId);
        if (checkedIn[tokenId]) revert AlreadyCheckedIn();
        checkedIn[tokenId] = true;
        emit CheckedIn(tokenId, holder);
    }

    function withdraw() external onlyOwner {
        (bool ok,) = owner().call{value: address(this).balance}("");
        if (!ok) revert TransferFailed();
    }

    function _baseURI() internal view override returns (string memory) {
        return baseTokenURI;
    }
}
```

`tokenURI(5)` của OpenZeppelin trả về `_baseURI()` nối với `"5"`, nên chỉ cần đặt một đường dẫn gốc. `_requireOwned` revert nếu vé không tồn tại.

Ở cổng, ban tổ chức kiểm tra người cầm vé bằng cách yêu cầu họ **ký một thông điệp** bằng ví (không tốn phí, không tạo giao dịch), khôi phục địa chỉ từ chữ ký, đối chiếu với `ownerOf(tokenId)`, rồi gọi `checkIn`. Ai chụp màn hình vé của người khác cũng không ký được, vì không có khóa bí mật.

Test cho hai contract, file `test/Tokens.t.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {DongToken} from "../src/DongToken.sol";
import {ConcertTicket} from "../src/ConcertTicket.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

contract DongTokenTest is Test {
    DongToken dong;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");

    function setUp() public {
        dong = new DongToken(owner);
    }

    function test_OwnerMints() public {
        vm.prank(owner);
        dong.mint(alice, 1_000_000e6); // 1 triệu DONG
        assertEq(dong.balanceOf(alice), 1_000_000e6);
        assertEq(dong.decimals(), 6);
    }

    function test_RevertWhen_StrangerMints() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        dong.mint(alice, 1);
    }

    function test_RevertWhen_TransferMoreThanBalance() public {
        vm.prank(owner);
        dong.mint(alice, 5e6);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, alice, 5e6, 6e6)
        );
        dong.transfer(owner, 6e6);
    }
}

contract ConcertTicketTest is Test {
    ConcertTicket ticket;
    address organizer = makeAddr("organizer");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        vm.prank(organizer);
        ticket = new ConcertTicket("https://example.com/tickets/");
        vm.deal(alice, 1 ether);
    }

    function test_BuyTransferCheckIn() public {
        vm.prank(alice);
        uint256 id = ticket.buy{value: 0.01 ether}();
        assertEq(id, 1);
        assertEq(ticket.ownerOf(1), alice);
        assertEq(ticket.tokenURI(1), "https://example.com/tickets/1");

        vm.prank(alice);
        ticket.transferFrom(alice, bob, 1); // bán lại cho bob
        assertEq(ticket.ownerOf(1), bob);

        vm.prank(organizer);
        ticket.checkIn(1);
        assertTrue(ticket.checkedIn(1));

        vm.prank(organizer);
        vm.expectRevert(ConcertTicket.AlreadyCheckedIn.selector);
        ticket.checkIn(1);
    }

    function test_RevertWhen_WrongPrice() public {
        vm.prank(alice);
        vm.expectRevert(ConcertTicket.WrongPrice.selector);
        ticket.buy{value: 0.001 ether}();
    }

    function test_WithdrawSales() public {
        vm.prank(alice);
        ticket.buy{value: 0.01 ether}();
        vm.prank(organizer);
        ticket.withdraw();
        assertEq(organizer.balance, 0.01 ether);
    }
}
```

OpenZeppelin 5 báo lỗi bằng custom error có tham số, ví dụ `ERC20InsufficientBalance(người gửi, số dư, số cần)`. Test kiểm tra đúng lỗi và đúng tham số bằng `abi.encodeWithSelector`. Thông báo lỗi rõ ràng như vậy giúp ứng dụng hiển thị cho người dùng "bạn chỉ có 5 DONG" thay vì "giao dịch thất bại".

```bash
forge test
```
```
Ran 3 tests for test/SimpleToken.t.sol:SimpleTokenTest
...
Ran 3 tests for test/Tokens.t.sol:DongTokenTest
...
Ran 3 tests for test/Tokens.t.sol:ConcertTicketTest
...
Ran 3 test suites: 9 tests passed, 0 failed, 0 skipped (9 total tests)
```

#### Các chuẩn khác nên biết

- **ERC-1155**: một contract chứa nhiều loại token, cả fungible lẫn non-fungible. Hợp với game: 1000 "bình máu" giống nhau và một "thanh kiếm huyền thoại" duy nhất trong cùng contract.
- **EIP-2612 (permit)**: thay bước `approve` bằng một **chữ ký** không tốn phí, gộp hai giao dịch thành một.
- **ERC-4626**: chuẩn cho "kho" (vault) nhận token và trả lãi, dùng nhiều trong DeFi.

#### Tóm tắt

- Token là một contract giữ bảng số dư. ERC-20 cho token giống nhau, ERC-721 cho token duy nhất.
- `decimals` chỉ để hiển thị, contract luôn lưu số nguyên.
- Contract không biết khi nhận token qua `transfer`, nên dùng `approve` + `transferFrom`. Cẩn thận với approve vô hạn.
- NFT chỉ lưu ID và chủ sở hữu trên chain, metadata nằm ngoài chain.
- Dùng OpenZeppelin thay vì tự viết, viết test cả trường hợp lỗi.

Code của token đơn giản, nhưng contract giữ tiền là mục tiêu hấp dẫn nhất thế giới cho hacker. Bài tiếp theo: các lỗ hổng phổ biến, và ta sẽ tự tay **tấn công** một contract.
