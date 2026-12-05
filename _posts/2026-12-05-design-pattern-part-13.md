---
layout: post
title:  "323. Design Pattern với Ruby (Bài 13: State)."
date:   2026-12-05 17:12:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**State** cho phép một object **đổi hành vi khi trạng thái bên trong của nó thay đổi**, đến mức trông như nó đổi sang một class khác. Mỗi trạng thái là một object riêng, biết mình được làm gì, không được làm gì, và chuyển sang trạng thái nào tiếp theo. Đơn hàng, thanh toán, hồ sơ xin việc, bài viết chờ duyệt... hầu hết model "có vòng đời" trong ứng dụng web đều là ứng viên của pattern này.

#### Vấn đề

Đơn hàng đi qua các trạng thái: chờ thanh toán → đã thanh toán → đang giao → đã giao. Được hủy khi chưa giao; hủy sau khi đã trả tiền thì phải hoàn tiền. Viết bằng một biến <mark>@status</mark> và <mark>case</mark>:

```ruby
class MessyOrder
  attr_reader :status

  def initialize = @status = :pending

  def pay
    case @status
    when :pending then @status = :paid
    when :paid, :shipped, :delivered then raise "đơn đã thanh toán rồi"
    when :cancelled then raise "đơn đã hủy"
    end
  end

  def cancel
    case @status
    when :pending then @status = :cancelled
    when :paid
      puts "  hoàn tiền"
      @status = :cancelled
    when :shipped, :delivered then raise "đơn đã giao, không hủy được"
    when :cancelled then raise "đơn đã hủy rồi"
    end
  end

  # ship, deliver, refund, change_address... mỗi method lại một case như vậy
end

order = MessyOrder.new
order.pay
order.cancel
p order.status
```
```
  hoàn tiền
:cancelled
```

Với 5 trạng thái và 4 hành động đã có 20 ô cần xử lý, rải trong 4 cái <mark>case</mark>. Thêm trạng thái "đã trả hàng" là phải sửa từng <mark>case</mark>, và rất dễ quên một nhánh: Ruby không báo lỗi khi <mark>case</mark> không khớp nhánh nào, nó lặng lẽ trả về <mark>nil</mark>. Muốn biết "khi đang giao thì làm được gì", phải đọc hết mọi method.

#### Ý tưởng

Lật bảng lại: thay vì **mỗi hành động** chứa một <mark>case</mark> theo trạng thái, hãy để **mỗi trạng thái** là một class chứa mọi hành động của nó. Đơn hàng (**context**) giữ object trạng thái hiện tại và chuyển mọi lời gọi cho nó. Chuyển trạng thái là thay object đó bằng object khác.

Sơ đồ trạng thái của đơn hàng:

![Sơ đồ chuyển trạng thái của đơn hàng]({{ site.baseurl }}/assets/images/post_323/state-machine.svg)

Và sơ đồ class hiện thực nó:

![Sơ đồ class của State]({{ site.baseurl }}/assets/images/post_323/state-uml.svg)

#### Cài đặt

Class trạng thái cơ sở mặc định **từ chối** mọi hành động. Mỗi trạng thái con chỉ ghi đè những hành động nó cho phép:

```ruby
class InvalidTransition < StandardError; end

class OrderState
  def pay(order) = reject(order, "thanh toán")
  def ship(order) = reject(order, "giao hàng")
  def deliver(order) = reject(order, "xác nhận đã giao")
  def cancel(order) = reject(order, "hủy")

  private

  def reject(order, action)
    raise InvalidTransition, "đơn #{order.id} đang ở trạng thái '#{label}', không thể #{action}"
  end
end

class PendingState < OrderState
  def label = "chờ thanh toán"

  def pay(order)
    order.log("nhận #{order.total}đ")
    order.transition_to(OrderStates::PAID)
  end

  def cancel(order) = order.transition_to(OrderStates::CANCELLED)
end

class PaidState < OrderState
  def label = "đã thanh toán"

  def ship(order)
    order.tracking = "VD#{order.id}"
    order.transition_to(OrderStates::SHIPPED)
  end

  def cancel(order)
    order.log("hoàn #{order.total}đ")
    order.transition_to(OrderStates::CANCELLED)
  end
end

class ShippedState < OrderState
  def label = "đang giao"
  def deliver(order) = order.transition_to(OrderStates::DELIVERED)
end

class DeliveredState < OrderState
  def label = "đã giao"
end

class CancelledState < OrderState
  def label = "đã hủy"
end

# trạng thái không giữ dữ liệu riêng nên mỗi loại chỉ cần một object, dùng chung
module OrderStates
  PENDING = PendingState.new
  PAID = PaidState.new
  SHIPPED = ShippedState.new
  DELIVERED = DeliveredState.new
  CANCELLED = CancelledState.new
end
```

Context: đơn hàng chỉ chuyển tiếp lời gọi cho trạng thái hiện tại.

```ruby
class Order
  attr_reader :id, :total, :state
  attr_accessor :tracking

  def initialize(id, total)
    @id = id
    @total = total
    @state = OrderStates::PENDING
  end

  %i[pay ship deliver cancel].each do |action|
    define_method(action) do
      @state.public_send(action, self)
      self
    end
  end

  def transition_to(new_state)
    log("#{@state.label} -> #{new_state.label}")
    @state = new_state
  end

  def log(message) = puts("  [đơn #{id}] #{message}")
end

Order.new(1, 120_000).pay.ship.deliver
Order.new(2, 80_000).pay.cancel

begin
  Order.new(3, 50_000).pay.ship.cancel
rescue InvalidTransition => e
  puts "Lỗi: #{e.message}"
end
```
```
  [đơn 1] nhận 120000đ
  [đơn 1] chờ thanh toán -> đã thanh toán
  [đơn 1] đã thanh toán -> đang giao
  [đơn 1] đang giao -> đã giao
  [đơn 2] nhận 80000đ
  [đơn 2] chờ thanh toán -> đã thanh toán
  [đơn 2] hoàn 80000đ
  [đơn 2] đã thanh toán -> đã hủy
  [đơn 3] nhận 50000đ
  [đơn 3] chờ thanh toán -> đã thanh toán
  [đơn 3] đã thanh toán -> đang giao
Lỗi: đơn 3 đang ở trạng thái 'đang giao', không thể hủy
```

Những gì đã được cải thiện:
- Muốn biết "đang giao thì làm được gì", mở đúng một class <mark>ShippedState</mark>.
- Thêm trạng thái "đã trả hàng" là thêm một class và sửa đúng những trạng thái dẫn tới nó (<mark>DeliveredState#return_items</mark>), không đụng tới các trạng thái khác.
- Hành động không hợp lệ luôn bị từ chối với thông báo rõ ràng, vì mặc định của class cơ sở là từ chối. Không còn nhánh <mark>case</mark> bị quên trả về <mark>nil</mark>.
- Logic riêng của từng bước (hoàn tiền khi hủy đơn đã trả, tạo mã vận đơn khi giao) nằm đúng trong trạng thái của nó.

Khi lưu vào database, lưu tên trạng thái (<mark>"paid"</mark>) và dựng lại object trạng thái lúc đọc ra bằng một Hash tra cứu, giống Simple Factory ở bài 3.

#### Phiên bản gọn: bảng chuyển trạng thái

Nếu các trạng thái chỉ khác nhau ở chỗ **được chuyển đi đâu** chứ không có logic riêng, một Hash là đủ, không cần class cho mỗi trạng thái:

```ruby
class Article
  TRANSITIONS = {
    draft: { submit: :in_review },
    in_review: { approve: :published, reject: :draft },
    published: { archive: :archived }
  }.freeze

  attr_reader :status

  def initialize = @status = :draft

  def fire(event)
    target = TRANSITIONS.dig(@status, event)
    raise InvalidTransition, "không thể #{event} khi đang #{@status}" unless target

    @status = target
    self
  end

  def available_events = TRANSITIONS.fetch(@status, {}).keys
end

article = Article.new
p article.available_events
article.fire(:submit).fire(:reject).fire(:submit).fire(:approve)
p article.status
p article.available_events

begin
  article.fire(:submit)
rescue InvalidTransition => e
  puts e.message
end
```
```
[:submit]
:published
[:archive]
không thể submit khi đang published
```

Bảng này đọc như chính sơ đồ trạng thái, lại dùng được để hiển thị nút nào trên giao diện (<mark>available_events</mark>). Quy tắc chọn: trạng thái khác nhau chủ yếu ở **luồng** thì dùng bảng; khác nhau ở **hành vi** (mỗi bước làm việc riêng) thì dùng class State.

#### State trong Rails

<mark>enum</mark> của Rails cho bạn tên trạng thái và các method tiện ích, nhưng **không** kiểm soát luồng chuyển: <mark>order.delivered!</mark> chạy được ngay cả khi đơn chưa thanh toán.

```rb
class Order < ApplicationRecord
  enum :status, { pending: 0, paid: 1, shipped: 2, delivered: 3, cancelled: 4 }
end

order.pending?    # => true
order.delivered!  # không ai ngăn cả
```

Khi luồng chuyển quan trọng, dùng gem máy trạng thái như **AASM** hoặc **state_machines**, chúng gộp cả bảng chuyển lẫn hành vi mỗi bước:

```rb
class Order < ApplicationRecord
  include AASM

  aasm column: :status do
    state :pending, initial: true
    state :paid, :shipped, :delivered, :cancelled

    event :pay do
      transitions from: :pending, to: :paid, after: :capture_payment
    end

    event :ship do
      transitions from: :paid, to: :shipped
    end

    event :cancel do
      transitions from: :pending, to: :cancelled
      transitions from: :paid, to: :cancelled, after: :refund_payment
    end
  end
end

order.may_ship? # => false
order.pay!      # chuyển trạng thái, gọi capture_payment, lưu vào database
```

#### State và Strategy

Sơ đồ class của State gần như giống hệt Strategy (bài 10): context giữ một object, chuyển lời gọi cho nó. Khác nhau ở **ai đổi object đó**:
- **Strategy**: bên ngoài chọn và truyền vào. Các strategy không biết nhau.
- **State**: chính các trạng thái quyết định chuyển sang trạng thái nào (<mark>order.transition_to(PAID)</mark>). Các trạng thái biết nhau, cùng tạo thành một máy trạng thái.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Nhiều method cùng có một <mark>case</mark> theo trạng thái | Chỉ có hai trạng thái (bật/tắt): một biến boolean là đủ |
| Có quy tắc chuyển trạng thái cần được bảo vệ | Trạng thái chỉ để hiển thị, không ràng buộc gì |
| Mỗi trạng thái có logic riêng đáng kể | Chỉ khác nhau ở luồng chuyển: dùng bảng chuyển trạng thái |

#### Tóm tắt

- State = mỗi trạng thái là một object chứa hành vi của chính nó; context chuyển lời gọi và đổi object khi chuyển trạng thái.
- Class trạng thái cơ sở từ chối mọi thứ; trạng thái con chỉ mở những gì được phép.
- Luồng đơn giản: bảng chuyển trạng thái bằng Hash.
- Rails: <mark>enum</mark> không chặn chuyển sai; dùng AASM hoặc state_machines khi luồng quan trọng.

Bài cuối của series: **Template Method**, và một bảng tổng kết để chọn pattern.
