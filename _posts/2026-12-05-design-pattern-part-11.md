---
layout: post
title:  "321. Design Pattern với Ruby (Bài 11: Observer)."
date:   2026-12-05 17:10:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Observer** cho phép một object (**subject**, hay **publisher**) báo cho nhiều object khác (**observer**, hay **subscriber**) mỗi khi có chuyện xảy ra, mà không cần biết các observer đó là ai. Observer tự đăng ký, tự hủy đăng ký. Subject chỉ việc hô lên "tôi vừa được thanh toán". Đây là nền tảng của mọi hệ thống sự kiện: từ <mark>addEventListener</mark> trong trình duyệt, callback của ActiveRecord, cho tới message queue giữa các service.

#### Vấn đề

Khi một đơn hàng được thanh toán, shop cần: gửi biên nhận, trừ kho, cộng điểm thành viên, ghi nhận cho bộ phận phân tích. Cách thẳng nhất:

```rb
class Order
  def pay!
    update!(status: "paid")
    ReceiptMailer.new.deliver(self)
    Inventory.new.deduct(self)
    LoyaltyPoints.new.add(self)
    Analytics.new.track(self)
  end
end
```

<mark>Order</mark> giờ phụ thuộc vào bốn class ở bốn mảng khác nhau. Thêm "gửi tin nhắn Zalo" là phải mở <mark>Order</mark> ra sửa. Test <mark>pay!</mark> phải giả lập cả bốn. Gửi email lỗi thì trừ kho cũng không chạy. Và <mark>Order</mark>, một model lõi, biến thành nơi ai cũng phải chạm vào.

#### Ý tưởng

Đảo chiều phụ thuộc: thay vì <mark>Order</mark> gọi từng bên, **các bên tự đăng ký** với <mark>Order</mark>. <mark>Order</mark> chỉ giữ một danh sách "những ai muốn biết", và khi có sự kiện thì lần lượt gọi họ qua một interface chung.

![Sơ đồ class của Observer]({{ site.baseurl }}/assets/images/post_321/observer-uml.svg)

#### Cài đặt

```ruby
module Publisher
  def subscribe(callable = nil, &block)
    subscribers << (callable || block)
    self
  end

  def unsubscribe(callable) = subscribers.delete(callable)

  private

  def subscribers = @subscribers ||= []
  def publish(event, *payload) = subscribers.each { |s| s.call(event, *payload) }
end

class Order
  include Publisher

  attr_reader :id, :total, :status

  def initialize(id, total)
    @id = id
    @total = total
    @status = :pending
  end

  def pay!
    @status = :paid
    publish(:paid, self)
  end

  def cancel!
    @status = :cancelled
    publish(:cancelled, self)
  end
end

class ReceiptMailer
  def call(event, order)
    puts "[mail] gửi biên nhận đơn #{order.id}" if event == :paid
  end
end

class LoyaltyPoints
  attr_reader :points

  def initialize = @points = 0

  def call(event, order)
    case event
    when :paid then @points += order.total / 10_000
    when :cancelled then @points -= order.total / 10_000
    end
  end
end

loyalty = LoyaltyPoints.new
order = Order.new(42, 350_000)
order.subscribe(ReceiptMailer.new)
     .subscribe(loyalty)
     .subscribe { |event, o| puts "[analytics] #{event} đơn #{o.id}" }

order.pay!
puts "Điểm sau khi trả tiền: #{loyalty.points}"
order.cancel!
puts "Điểm sau khi hủy: #{loyalty.points}"
```
```
[mail] gửi biên nhận đơn 42
[analytics] paid đơn 42
Điểm sau khi trả tiền: 35
[analytics] cancelled đơn 42
Điểm sau khi hủy: 0
```

<mark>Order</mark> không còn nhắc tới mailer, điểm thưởng hay analytics. Interface của observer là <mark>call(event, payload)</mark>, nên class, lambda hay block đều làm observer được.

#### Event bus: đăng ký theo tên sự kiện

Đăng ký trên **từng object** <mark>order</mark> như trên ít khi tiện trong ứng dụng thật, vì mỗi request tạo ra object đơn hàng mới. Thường người ta dùng một **event bus** trung tâm: subject phát sự kiện có tên lên bus, observer đăng ký theo tên. Thêm một chi tiết quan trọng: **một observer lỗi không được làm hỏng các observer khác**.

```ruby
class EventBus
  def initialize = @handlers = Hash.new { |hash, key| hash[key] = [] }

  def subscribe(event, &handler) = @handlers[event] << handler

  def publish(event, **payload)
    @handlers[event].each do |handler|
      handler.call(**payload)
    rescue StandardError => e
      puts "  (bỏ qua lỗi trong handler của #{event}: #{e.message})"
    end
  end
end

BUS = EventBus.new

BUS.subscribe("order.paid") { |order_id:, total:| puts "[kho] trừ hàng cho đơn #{order_id}" }
BUS.subscribe("order.paid") { |order_id:, **| raise "SMTP timeout" }
BUS.subscribe("order.paid") { |order_id:, total:| puts "[điểm] +#{total / 10_000} cho đơn #{order_id}" }
BUS.subscribe("user.signed_up") { |email:| puts "[mail] chào mừng #{email}" }

BUS.publish("order.paid", order_id: 7, total: 120_000)
BUS.publish("user.signed_up", email: "an@example.com")
BUS.publish("order.refunded", order_id: 7)
```
```
[kho] trừ hàng cho đơn 7
  (bỏ qua lỗi trong handler của order.paid: SMTP timeout)
[điểm] +12 cho đơn 7
[mail] chào mừng an@example.com
```

Sự kiện <mark>order.refunded</mark> chưa có ai nghe thì cũng không sao: bên phát không cần biết có ai nghe hay không. Đây chính là mô hình **publish/subscribe** (pub/sub). Khác biệt nhỏ với Observer gốc: ở pub/sub, publisher và subscriber không trỏ tới nhau mà cùng nói chuyện qua bus.

#### Thư viện chuẩn: Observable

Ruby có module <mark>Observable</mark> từ rất lâu. Từ Ruby 3.4, nó được tách thành bundled gem <mark>observer</mark>: chạy <mark>ruby</mark> trực tiếp vẫn <mark>require</mark> được, nhưng trong dự án dùng Bundler phải thêm <mark>gem "observer"</mark> vào Gemfile.

```ruby
require "observer"

class PriceTicker
  include Observable

  def update_price(sku, price)
    changed                      # đánh dấu "có thay đổi", không có dòng này thì không ai được báo
    notify_observers(sku, price) # gọi method update của từng observer
  end
end

class PriceAlert
  def initialize(limit) = @limit = limit
  def update(sku, price) = (puts "[cảnh báo] #{sku} vượt #{@limit}: #{price}" if price > @limit)
end

ticker = PriceTicker.new
ticker.add_observer(PriceAlert.new(60_000))
ticker.update_price("PHO", 55_000)
ticker.update_price("PHO", 65_000)
```
```
[cảnh báo] PHO vượt 60000: 65000
```

Ngày nay ít code mới dùng <mark>Observable</mark>, vì block và event bus tự viết linh hoạt hơn, nhưng nó cho thấy hình dạng chuẩn của pattern: <mark>add_observer</mark>, <mark>delete_observer</mark>, <mark>notify_observers</mark>.

#### Observer trong Rails

**Callback của ActiveRecord** là observer gắn ngay trong model:

```rb
class Order < ApplicationRecord
  after_commit :send_receipt, on: :update, if: -> { saved_change_to_status?(to: "paid") }

  private

  def send_receipt = ReceiptMailer.with(order: self).paid.deliver_later
end
```

Dùng <mark>after_commit</mark> chứ không dùng <mark>after_save</mark> cho việc gửi ra ngoài: <mark>after_save</mark> chạy *bên trong* transaction, nếu transaction bị rollback sau đó thì email đã lỡ gửi cho một đơn không tồn tại.

**ActiveSupport::Notifications** là event bus có sẵn của Rails, chính Rails dùng nó để đo thời gian mỗi request, mỗi câu SQL, mỗi lần render view:

```rb
# nơi phát
ActiveSupport::Notifications.instrument("paid.order", order_id: order.id, total: order.total)

# nơi nghe, ví dụ trong config/initializers/order_events.rb
ActiveSupport::Notifications.subscribe("paid.order") do |event|
  Rails.logger.info("Đơn #{event.payload[:order_id]} đã thanh toán sau #{event.duration.round(1)}ms")
end

# nghe sự kiện có sẵn của Rails: mọi câu SQL
ActiveSupport::Notifications.subscribe("sql.active_record") { |event| ... }
```

Các gem như **Wisper** cung cấp pub/sub đầy đủ hơn; ở tầng giữa các service thì đó là Kafka, RabbitMQ, Redis pub/sub: cùng ý tưởng, chỉ là qua mạng.

#### Những cái bẫy của Observer

1. **Luồng chạy bị ẩn.** Đọc <mark>pay!</mark> không thấy ai sẽ chạy. Debug "tại sao email gửi hai lần" phải đi tìm mọi chỗ đăng ký. Hãy đăng ký ở chỗ dễ tìm (một initializer, một file <mark>subscribers/</mark>).
2. **Thứ tự không nên được dựa vào.** Nếu observer B cần A chạy trước, đó là một quy trình, hãy viết tường minh (Facade, bài 7) thay vì trông chờ thứ tự đăng ký.
3. **Đồng bộ là chậm.** Observer chạy trong cùng request; gửi email, gọi API thì nên đẩy sang background job.
4. **Rò rỉ bộ nhớ.** Subject sống lâu (một object toàn cục) giữ tham chiếu tới observer, observer không bao giờ được giải phóng. Nhớ <mark>unsubscribe</mark> khi observer không còn dùng.
5. **Vòng lặp sự kiện.** Observer A sửa subject, subject phát sự kiện, A lại được gọi... Cẩn thận khi observer thay đổi chính thứ nó đang nghe.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Một sự kiện có nhiều bên quan tâm, số bên thay đổi theo thời gian | Chỉ có đúng một bên nhận và luôn luôn có: gọi thẳng rõ ràng hơn |
| Muốn module lõi (đơn hàng) không phụ thuộc module phụ (email, analytics) | Các bước có thứ tự và phụ thuộc kết quả của nhau |
| Hệ thống plugin, cho người khác "móc" vào | Cần biết chắc mọi bước đã chạy xong trước khi trả lời người dùng |

#### Tóm tắt

- Observer = subject giữ danh sách người nghe và báo cho họ qua một interface chung.
- Event bus/pub-sub: đăng ký theo tên sự kiện, publisher và subscriber không biết nhau.
- Cô lập lỗi giữa các observer; việc chậm thì đẩy sang background job.
- Rails: callback (<mark>after_commit</mark>), <mark>ActiveSupport::Notifications</mark>.

Bài tiếp theo: **Command**, biến một hành động thành object để xếp hàng, ghi lại, và hoàn tác.
