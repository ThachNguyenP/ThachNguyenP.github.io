---
layout: post
title:  "322. Design Pattern với Ruby (Bài 12: Command)."
date:   2026-12-05 17:11:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Command** biến một **yêu cầu hành động** thành một object. Thay vì gọi thẳng <mark>cart.add("PHO", 2)</mark>, ta tạo object <mark>AddItem.new(cart, "PHO", 2)</mark> chứa đủ thông tin để thực hiện hành động đó *lúc nào cũng được*. Khi hành động đã là object, ta làm được những việc không thể làm với một lời gọi method: lưu vào lịch sử để **hoàn tác**, xếp vào **hàng đợi** để chạy sau, **ghi log** để chạy lại, gom nhiều hành động thành **một lô**.

#### Vấn đề

Trang giỏ hàng cho phép thêm món, bỏ món, nhập mã giảm giá. Người dùng muốn có nút **Hoàn tác** và **Làm lại**, như trong trình soạn thảo. Với lời gọi method trực tiếp, hành động xong là mất dấu: không còn biết vừa làm gì, với tham số nào, và làm ngược lại thế nào.

Một cách chữa cháy là lưu toàn bộ giỏ hàng trước mỗi thao tác (snapshot). Với giỏ hàng nhỏ thì được, nhưng với tài liệu lớn, hay khi thao tác đụng tới hệ thống bên ngoài (đã gửi request, đã trừ kho), chụp lại toàn bộ trạng thái là không khả thi. Cần biết **từng hành động** và **cách đảo ngược nó**.

#### Ý tưởng

Mỗi hành động là một class có hai method: <mark>execute</mark> (làm) và <mark>undo</mark> (đảo ngược). Object command giữ tham chiếu tới **receiver** (object thật sự làm việc, ở đây là giỏ hàng) và mọi tham số cần thiết. Một **invoker** (ở đây là lịch sử thao tác) chạy command và giữ chúng lại, không cần biết command bên trong làm gì.

![Sơ đồ class của Command]({{ site.baseurl }}/assets/images/post_322/command-uml.svg)

#### Cài đặt

Receiver: giỏ hàng, không biết gì về undo.

```ruby
class Cart
  attr_reader :coupon

  def initialize
    @items = Hash.new(0)
    @coupon = nil
  end

  def add(sku, qty) = @items[sku] += qty

  # trả về số lượng thực sự bỏ ra (có thể ít hơn qty)
  def remove(sku, qty)
    removed = [qty, @items[sku]].min
    @items[sku] -= removed
    @items.delete(sku) if @items[sku].zero?
    removed
  end

  def coupon=(code)
    @coupon = code
  end

  def to_s
    list = @items.map { |sku, qty| "#{qty} #{sku}" }.join(", ")
    "[#{list}]#{" mã #{@coupon}" if @coupon}"
  end
end
```

Các command. Mỗi command nhớ đủ thông tin để tự đảo ngược chính nó:

```ruby
class AddItem
  def initialize(cart, sku, qty = 1) = (@cart, @sku, @qty = cart, sku, qty)
  def execute = @cart.add(@sku, @qty)
  def undo = @cart.remove(@sku, @qty)
  def to_s = "thêm #{@qty} #{@sku}"
end

class RemoveItem
  def initialize(cart, sku, qty = 1) = (@cart, @sku, @qty = cart, sku, qty)
  def execute = @removed = @cart.remove(@sku, @qty)   # nhớ số thực sự đã bỏ
  def undo = (@cart.add(@sku, @removed) if @removed.positive?)
  def to_s = "bỏ #{@qty} #{@sku}"
end

class ApplyCoupon
  def initialize(cart, code) = (@cart, @code = cart, code)

  def execute
    @previous = @cart.coupon   # nhớ mã cũ để trả lại khi undo
    @cart.coupon = @code
  end

  def undo = @cart.coupon = @previous
  def to_s = "áp mã #{@code}"
end
```

Invoker: lịch sử với hai ngăn xếp, một cho hoàn tác, một cho làm lại.

```ruby
class History
  def initialize
    @done = []
    @undone = []
  end

  def run(command)
    command.execute
    @done.push(command)
    @undone.clear # làm hành động mới thì không "làm lại" được nữa
    puts "  #{command}"
  end

  def undo
    command = @done.pop or return puts("  (không còn gì để hoàn tác)")
    command.undo
    @undone.push(command)
    puts "  hoàn tác: #{command}"
  end

  def redo
    command = @undone.pop or return puts("  (không còn gì để làm lại)")
    command.execute
    @done.push(command)
    puts "  làm lại: #{command}"
  end
end

cart = Cart.new
history = History.new

history.run(AddItem.new(cart, "PHO", 2))
history.run(AddItem.new(cart, "TRA_DA", 3))
history.run(RemoveItem.new(cart, "TRA_DA", 5))
history.run(ApplyCoupon.new(cart, "GIAM10"))
puts cart

history.undo
history.undo
puts cart

history.redo
puts cart

history.undo
history.undo
history.undo
history.undo
puts cart
```
```
  thêm 2 PHO
  thêm 3 TRA_DA
  bỏ 5 TRA_DA
  áp mã GIAM10
[2 PHO] mã GIAM10
  hoàn tác: áp mã GIAM10
  hoàn tác: bỏ 5 TRA_DA
[2 PHO, 3 TRA_DA]
  làm lại: bỏ 5 TRA_DA
[2 PHO]
  hoàn tác: bỏ 5 TRA_DA
  hoàn tác: thêm 3 TRA_DA
  hoàn tác: thêm 2 PHO
  (không còn gì để hoàn tác)
[]
```

Để ý <mark>RemoveItem</mark>: người dùng bấm bỏ 5 trà đá nhưng giỏ chỉ có 3. Command nhớ con số **thực sự** đã bỏ (3), nên hoàn tác trả lại đúng 3. Đây là phần khó nhất khi viết undo: command phải lưu đủ trạng thái để đảo ngược chính xác, không chỉ lưu tham số đầu vào.

#### Macro command: nhiều hành động thành một

Nút "Đặt lại món như lần trước" thêm nhiều món một lúc. Người dùng mong bấm hoàn tác **một lần** là bỏ hết. Gom command thành một command lớn (đây cũng là Composite, bài 9):

```ruby
class Batch
  def initialize(name, commands) = (@name, @commands = name, commands)
  def execute = @commands.each(&:execute)
  def undo = @commands.reverse_each(&:undo)
  def to_s = "#{@name} (#{@commands.size} thao tác)"
end

cart = Cart.new
history = History.new
history.run(Batch.new("đặt lại đơn cũ", [
  AddItem.new(cart, "BUN_CHA", 2),
  AddItem.new(cart, "NEM", 1),
  ApplyCoupon.new(cart, "KHACHQUEN")
]))
puts cart
history.undo
puts cart
```
```
  đặt lại đơn cũ (3 thao tác)
[2 BUN_CHA, 1 NEM] mã KHACHQUEN
  hoàn tác: đặt lại đơn cũ (3 thao tác)
[]
```

Hoàn tác macro đi theo **thứ tự ngược** (<mark>reverse_each</mark>): việc làm sau cùng được gỡ trước, như cởi áo khoác trước rồi mới cởi áo sơ mi.

#### Command thành dữ liệu: hàng đợi và chạy sau

Command chứa đủ thông tin để chạy, nên có thể **lưu lại dưới dạng dữ liệu** rồi dựng lại ở nơi khác, lúc khác. Đó chính là cách background job hoạt động:

```ruby
require "json"

COMMANDS = { "add" => AddItem, "remove" => RemoveItem }.freeze

queue = [
  { "type" => "add", "sku" => "PHO", "qty" => 1 },
  { "type" => "add", "sku" => "BANH_MI", "qty" => 2 },
  { "type" => "remove", "sku" => "PHO", "qty" => 1 }
].map(&:to_json) # như thể đọc ra từ Redis hay database

cart = Cart.new
queue.each do |json|
  data = JSON.parse(json)
  COMMANDS.fetch(data["type"]).new(cart, data["sku"], data["qty"]).execute
end
puts cart
```
```
[2 BANH_MI]
```

Trong Rails, mỗi **Active Job** là một command: <mark>OrderReceiptJob.perform_later(order)</mark> đóng gói tên job và tham số (record được tham chiếu qua GlobalID), lưu vào hàng đợi, worker ở process khác dựng lại object và gọi <mark>perform</mark>. Lưu lại chuỗi command còn cho phép **ghi log để chạy lại** (event sourcing dựa trên ý này: trạng thái hiện tại = chạy lại mọi sự kiện từ đầu).

#### Phiên bản Ruby: proc là command đơn giản

Nếu không cần undo, một command chỉ là "một đoạn code để chạy sau". Ruby có sẵn thứ đó: proc và lambda.

```ruby
tasks = []
tasks << -> { puts "  dọn file tạm" }
tasks << -> { puts "  gửi báo cáo ngày" }
tasks << proc { puts "  xoay vòng log" }

puts "Chạy lúc nửa đêm:"
tasks.each(&:call)
```
```
Chạy lúc nửa đêm:
  dọn file tạm
  gửi báo cáo ngày
  xoay vòng log
```

<mark>at_exit { ... }</mark>, <mark>Thread.new { ... }</mark>, <mark>Signal.trap("TERM") { ... }</mark> đều nhận command dạng block để chạy vào lúc khác.

#### Command trong Rails

- **Migration** là command có undo đúng nghĩa: <mark>up</mark>/<mark>down</mark>, hoặc <mark>change</mark> mà Rails tự suy ra cách đảo ngược. <mark>bin/rails db:rollback</mark> là nút "hoàn tác".

```rb
class AddPhoneToUsers < ActiveRecord::Migration[8.0]
  def change
    add_column :users, :phone, :string  # Rails biết đảo ngược: remove_column
  end
end
```

- **Active Job**: command xếp hàng, như ở trên.
- **Rake task, Thor command, <mark>bin/rails generate</mark>**: mỗi lệnh là một object command; <mark>bin/rails destroy</mark> là undo của <mark>generate</mark>.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Cần hoàn tác/làm lại | Chỉ gọi method rồi quên: tạo class command là thừa |
| Cần xếp hàng, hẹn giờ, chạy ở process khác | Một block là đủ: đừng tạo class chỉ có mỗi <mark>execute</mark> |
| Cần ghi lại lịch sử thao tác để kiểm toán hoặc chạy lại | Hành động không đảo ngược được (đã gửi email) mà vẫn hứa có undo |

#### Tóm tắt

- Command = đóng gói hành động + tham số + receiver thành một object.
- Có object rồi thì lưu được lịch sử (undo/redo), gom lô (macro), xếp hàng, ghi log.
- Undo đúng đòi hỏi command nhớ trạng thái thực tế đã thay đổi, không chỉ tham số.
- Ruby: proc/lambda là command không có undo; Active Job và migration là command trong Rails.

Bài tiếp theo: **State**, khi hành vi của một object thay đổi hoàn toàn theo trạng thái của nó.
