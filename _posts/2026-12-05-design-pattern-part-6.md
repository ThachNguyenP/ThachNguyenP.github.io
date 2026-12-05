---
layout: post
title:  "316. Design Pattern với Ruby (Bài 6: Decorator)."
date:   2026-12-05 17:05:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Decorator** thêm hành vi cho một object bằng cách **bọc** nó trong một object khác có **cùng interface**. Object bọc nhận lời gọi, làm thêm việc của mình (ghi log, cache, thử lại...), rồi chuyển tiếp cho object bên trong. Vì interface giống hệt nhau nên có thể bọc nhiều lớp chồng lên nhau, như búp bê Nga, và code bên ngoài không biết mình đang nói chuyện với lớp nào.

#### Vấn đề

Shop lấy giá sản phẩm từ một service chậm (gọi HTTP sang hệ thống kho). Dần dần cần thêm: ghi log mỗi lần gọi, cache lại giá, thử lại khi mạng chập chờn. Cách quen tay là kế thừa:

```rb
class PriceService; end
class LoggingPriceService < PriceService; end
class CachingPriceService < PriceService; end
class CachingLoggingPriceService < PriceService; end
class RetryingCachingLoggingPriceService < PriceService; end
# ... 3 tính năng bật/tắt độc lập = 8 tổ hợp, 8 class
```

Mỗi tính năng có thể bật hoặc tắt, nên số class con nhân lên theo cấp số. Kế thừa lại cố định lúc viết code: muốn bật cache cho môi trường production mà tắt ở test là phải chọn class khác.

#### Ý tưởng

Mỗi tính năng là **một class nhỏ** nhận object bên trong qua <mark>initialize</mark>, có cùng method <mark>price(sku)</mark>. Muốn tổ hợp nào thì bọc theo tổ hợp đó, ngay lúc chạy.

![Sơ đồ class của Decorator]({{ site.baseurl }}/assets/images/post_316/decorator-uml.svg)

Điểm mấu chốt trong sơ đồ: decorator vừa **là** một Component (cùng interface) vừa **chứa** một Component. Nhờ vậy decorator bọc được cả decorator khác.

#### Cài đặt

```ruby
class PriceService
  PRICES = { "PHO" => 55_000, "BANHMI" => 25_000 }.freeze

  attr_reader :calls

  def initialize = @calls = 0

  def price(sku)
    @calls += 1 # mỗi lần là một request HTTP thật, chậm
    PRICES.fetch(sku)
  end
end

class LoggingPrices
  def initialize(inner, log)
    @inner = inner
    @log = log
  end

  def price(sku)
    @log << "price(#{sku})"
    @inner.price(sku)
  end
end

class CachingPrices
  def initialize(inner)
    @inner = inner
    @cache = {}
  end

  def price(sku)
    @cache.fetch(sku) { @cache[sku] = @inner.price(sku) }
  end
end

service = PriceService.new
log = []
prices = CachingPrices.new(LoggingPrices.new(service, log))

3.times { prices.price("PHO") }
prices.price("BANHMI")

puts "Gọi service thật: #{service.calls} lần"
p log
```
```
Gọi service thật: 2 lần
["price(PHO)", "price(BANHMI)"]
```

Đọc từ ngoài vào: lời gọi tới <mark>CachingPrices</mark> trước; cache trúng thì trả luôn, trượt mới đi tiếp vào <mark>LoggingPrices</mark>, rồi tới service thật.

#### Thứ tự bọc có ý nghĩa

Đảo thứ tự, kết quả khác:

```ruby
service = PriceService.new
log = []
prices = LoggingPrices.new(CachingPrices.new(service), log)

3.times { prices.price("PHO") }

puts "Gọi service thật: #{service.calls} lần"
p log
```
```
Gọi service thật: 1 lần
["price(PHO)", "price(PHO)", "price(PHO)"]
```

Log nằm ngoài cache nên ghi lại **mọi** lời gọi, kể cả lời gọi trúng cache. Cả hai đều có thể đúng, tùy bạn muốn log cái gì. Khi đọc code dùng decorator, luôn để ý lớp nào ở ngoài cùng.

Thêm decorator thử lại khi lỗi mạng, không phải sửa dòng nào trong các class trên:

```ruby
class FlakyPriceService < PriceService
  def initialize(failures:)
    super()
    @failures = failures
  end

  def price(sku)
    if @failures.positive?
      @failures -= 1
      raise IOError, "timeout"
    end
    super
  end
end

class RetryingPrices
  def initialize(inner, attempts: 3)
    @inner = inner
    @attempts = attempts
  end

  def price(sku)
    tries = 0
    begin
      tries += 1
      @inner.price(sku)
    rescue IOError => e
      puts "  lần #{tries} lỗi: #{e.message}"
      retry if tries < @attempts
      raise
    end
  end
end

prices = RetryingPrices.new(FlakyPriceService.new(failures: 2))
puts prices.price("PHO")

begin
  RetryingPrices.new(FlakyPriceService.new(failures: 5)).price("PHO")
rescue IOError
  puts "Bỏ cuộc sau 3 lần"
end
```
```
  lần 1 lỗi: timeout
  lần 2 lỗi: timeout
55000
  lần 1 lỗi: timeout
  lần 2 lỗi: timeout
  lần 3 lỗi: timeout
Bỏ cuộc sau 3 lần
```

Giờ ba tính năng là ba class, ghép kiểu gì cũng được, ví dụ chỉ bật cache ở production:

```rb
prices = PriceService.new
prices = RetryingPrices.new(prices)
prices = CachingPrices.new(prices) if Rails.env.production?
prices = LoggingPrices.new(prices, Rails.logger)
```

#### Vấn đề "chuyển tiếp mọi method": SimpleDelegator

Decorator ở trên chỉ có <mark>price</mark>. Nếu service còn <mark>calls</mark>, <mark>currency</mark>, <mark>reload!</mark>... thì decorator phải viết lại từng method chỉ để chuyển tiếp, không thì gọi vào sẽ lỗi:

```ruby
begin
  CachingPrices.new(PriceService.new).calls
rescue NoMethodError => e
  puts e.message
end
```
```
undefined method 'calls' for an instance of CachingPrices
```

Thư viện chuẩn có <mark>SimpleDelegator</mark>: mọi method không định nghĩa trong decorator sẽ tự chuyển cho object bên trong, và <mark>super</mark> gọi sang method cùng tên của object bên trong.

```ruby
require "delegate"

class CachedPrices < SimpleDelegator
  def initialize(inner)
    super
    @cache = {}
  end

  def price(sku) = @cache.fetch(sku) { @cache[sku] = super }
end

service = PriceService.new
cached = CachedPrices.new(service)
2.times { cached.price("BANHMI") }

puts cached.calls
puts cached.__getobj__.equal?(service)
```
```
1
true
```

<mark>cached.calls</mark> được chuyển thẳng tới <mark>service</mark>. <mark>__getobj__</mark> trả về object bên trong khi thật sự cần.

#### Presenter: decorator cho view

Ứng dụng phổ biến nhất của Decorator trong Rails là **presenter** (gem Draper cũng theo ý này): bọc model để thêm các method định dạng hiển thị, giữ model sạch.

```ruby
Order = Struct.new(:id, :total, :created_at)

class OrderPresenter < SimpleDelegator
  def total_vnd = "#{total.to_s.reverse.scan(/\d{1,3}/).join('.').reverse} ₫"
  def created_on = created_at.strftime("%d/%m/%Y")
end

order = OrderPresenter.new(Order.new(42, 1_250_000, Time.new(2026, 12, 5, 9, 30)))
puts "Đơn ##{order.id}: #{order.total_vnd}, đặt ngày #{order.created_on}"
```
```
Đơn #42: 1.250.000 ₫, đặt ngày 05/12/2026
```

<mark>id</mark> tự chuyển cho <mark>Order</mark>, còn <mark>total_vnd</mark> và <mark>created_on</mark> là hành vi thêm vào. Model <mark>Order</mark> không biết gì về cách hiển thị.

#### Decorate từng object với extend

Ruby còn một cách: <mark>extend</mark> một module vào **một object cụ thể**. Method trong module đứng trước method của class, và <mark>super</mark> gọi về method gốc:

```ruby
module Discounted
  def price(sku) = (super * 0.9).round
end

normal = PriceService.new
sale = PriceService.new.extend(Discounted)

puts normal.price("PHO")
puts sale.price("PHO")
```
```
55000
49500
```

Gọn, nhưng khác decorator thật ở chỗ: object bị **sửa vĩnh viễn**, không gỡ ra được, và không giữ được bản gốc chưa giảm giá. <mark>Module#prepend</mark> còn mạnh hơn: nó đổi hành vi của **mọi** instance của class, nên giống vá class hơn là decorator.

#### Rack middleware: chuỗi decorator chạy mỗi request

Mỗi request vào ứng dụng Rails đi qua hơn hai chục middleware. Mỗi middleware là một decorator: cùng interface <mark>call(env)</mark>, nhận app bên trong qua <mark>initialize</mark>, làm việc của mình trước và/hoặc sau khi gọi vào trong. Mô phỏng thu nhỏ:

```ruby
app = ->(env) { [200, {}, ["Xin chào từ #{env['PATH_INFO']}"]] }

class RequireToken
  def initialize(app) = @app = app

  def call(env)
    return [401, {}, ["Thiếu token"]] unless env["HTTP_AUTHORIZATION"]

    @app.call(env)
  end
end

class AddHeader
  def initialize(app) = @app = app

  def call(env)
    status, headers, body = @app.call(env)
    [status, headers.merge("x-served-by" => "web-1"), body]
  end
end

stack = [AddHeader, RequireToken].reverse.reduce(app) { |inner, mw| mw.new(inner) }

p stack.call({ "PATH_INFO" => "/orders", "HTTP_AUTHORIZATION" => "Bearer abc" })
p stack.call({ "PATH_INFO" => "/orders" })
```
```
[200, {"x-served-by" => "web-1"}, ["Xin chào từ /orders"]]
[401, {"x-served-by" => "web-1"}, ["Thiếu token"]]
```

Lambda <mark>app</mark> cũng có method <mark>call</mark> nên được đối xử y như một middleware. Chạy <mark>bin/rails middleware</mark> trong một app Rails để xem toàn bộ chuỗi decorator thật.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Nhiều tính năng phụ bật/tắt độc lập (log, cache, retry, đo thời gian) | Chỉ có đúng một tổ hợp: viết thẳng vào class |
| Cần thêm hành vi cho object của thư viện mà không sửa được class | Code phụ thuộc vào kiểu cụ thể (<mark>is_a?</mark>, <mark>instance_of?</mark>): decorator làm hỏng các kiểm tra đó |
| Tách logic hiển thị khỏi model (presenter) | Bọc quá nhiều lớp: stack trace dài và khó lần theo |

#### Tóm tắt

- Decorator = cùng interface + chứa object bên trong + làm thêm việc trước/sau khi chuyển tiếp.
- Ghép tính năng lúc chạy thay vì nhân bản class con lúc viết code. Thứ tự bọc quan trọng.
- Trong Ruby: <mark>SimpleDelegator</mark> lo việc chuyển tiếp; <mark>extend</mark> decorate một object tại chỗ.
- Rack middleware và presenter là hai chỗ bạn gặp Decorator hằng ngày.

Bài tiếp theo: **Facade**, khi cần một cửa duy nhất cho cả một hệ thống con rắc rối.
