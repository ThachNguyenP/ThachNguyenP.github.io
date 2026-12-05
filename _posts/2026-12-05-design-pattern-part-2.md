---
layout: post
title:  "312. Design Pattern với Ruby (Bài 2: Singleton)."
date:   2026-12-05 17:01:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Singleton** đảm bảo một class chỉ có **đúng một instance** trong cả chương trình, và cho mọi nơi một cách để lấy instance đó. Đây là pattern dễ hiểu nhất trong 23 pattern của GoF, cũng là pattern bị dùng sai nhiều nhất, vì về bản chất nó là một **biến toàn cục** mặc áo đẹp.

#### Vấn đề

Ứng dụng cần đọc file cấu hình một lần lúc khởi động, rồi chỗ nào cũng cần đọc giá trị trong đó. Cách ngây thơ là chỗ nào cần thì tạo mới:

```ruby
class NaiveConfig
  @@loads = 0

  def initialize
    @@loads += 1
    # giả lập đọc file YAML tốn thời gian
    @values = { "currency" => "VND", "tax_rate" => 0.08 }
  end

  def [](key) = @values.fetch(key)
  def self.loads = @@loads
end

NaiveConfig.new["currency"]  # trong controller
NaiveConfig.new["tax_rate"]  # trong model
NaiveConfig.new["currency"]  # trong mailer
puts "Đọc file cấu hình #{NaiveConfig.loads} lần"
```
```
Đọc file cấu hình 3 lần
```

Ba lần đọc file cho cùng một nội dung. Tệ hơn, nếu một chỗ sửa cấu hình lúc chạy (ví dụ bật chế độ bảo trì), các chỗ khác không thấy, vì mỗi nơi giữ một object riêng.

#### Ý tưởng

Không cho bên ngoài gọi <mark>new</mark>. Class tự giữ instance duy nhất của mình trong một biến của class, và đưa ra một method (thường tên là <mark>instance</mark>) trả về instance đó, tạo ở lần gọi đầu tiên.

![Sơ đồ class của Singleton]({{ site.baseurl }}/assets/images/post_312/singleton-uml.svg)

#### Tự viết Singleton

```ruby
class AppConfig
  @instance = nil
  @lock = Mutex.new

  class << self
    def instance
      # Mutex để hai thread gọi cùng lúc không tạo ra hai object
      @lock.synchronize { @instance ||= new }
    end

    private :new
  end

  def initialize
    puts "Đọc config/app.yml..."
    @values = { "currency" => "VND", "maintenance" => false }
  end

  def [](key) = @values.fetch(key)
  def []=(key, value)
    @values[key] = value
  end
end

a = AppConfig.instance
b = AppConfig.instance
puts a.equal?(b)

a["maintenance"] = true
puts b["maintenance"]

begin
  AppConfig.new
rescue NoMethodError => e
  puts e.message
end
```
```
Đọc config/app.yml...
true
true
private method 'new' called for class AppConfig
```

Ba ý chính:
- <mark>private :new</mark> trong <mark>class << self</mark> khóa đường tạo object từ bên ngoài. Bên trong class vẫn gọi được <mark>new</mark>.
- <mark>@instance ||= new</mark> là **lazy initialization**: chỉ đọc file khi có người cần lần đầu.
- <mark>Mutex</mark> cần thiết khi chạy nhiều thread (Puma, Sidekiq). Không có nó, hai thread cùng thấy <mark>@instance</mark> là <mark>nil</mark> và cùng tạo object.

Lưu ý <mark>@instance</mark> ở đây là biến instance **của chính object class** <mark>AppConfig</mark>, không phải <mark>@@instance</mark>. Biến <mark>@@</mark> dùng chung với cả class con, thường gây bất ngờ, nên tránh.

#### Phiên bản Ruby: module Singleton

Thư viện chuẩn có sẵn module <mark>Singleton</mark> làm đúng những việc trên, kể cả phần thread-safe, và chặn luôn <mark>dup</mark>, <mark>clone</mark>:

```ruby
require "singleton"

class AuditLog
  include Singleton

  def initialize = @lines = []
  def log(msg) = @lines << msg
  def lines = @lines.dup
end

AuditLog.instance.log("khởi động")
AuditLog.instance.log("nhận request")
p AuditLog.instance.lines

begin
  AuditLog.instance.dup
rescue TypeError => e
  puts e.message
end
```
```
["khởi động", "nhận request"]
can't dup instance of singleton AuditLog
```

Trong code thật, gần như luôn dùng <mark>include Singleton</mark> thay vì tự viết.

#### Cách Ruby hơn nữa: module với method của module

Nếu "singleton" không cần trạng thái riêng, hoặc chỉ là một nhóm hàm tiện ích, không cần class luôn. Bản thân một module (hay một class) **đã là object duy nhất** trong Ruby:

```ruby
module Currency
  RATES = { "USD" => 25_400, "EUR" => 27_300 }.freeze

  module_function

  def to_vnd(amount, from)
    (amount * RATES.fetch(from)).round
  end
end

puts Currency.to_vnd(10, "USD")
```
```
254000
```

Hằng số đóng băng (<mark>freeze</mark>) cũng là một dạng singleton: được tạo một lần lúc load file, ai cũng đọc được, không ai sửa được.

#### Singleton trong Ruby và Rails

- <mark>Rails.application</mark>: đúng một object ứng dụng cho cả process.
- <mark>Rails.logger</mark>, <mark>Rails.cache</mark>: một object dùng chung, truy cập từ mọi nơi.
- <mark>nil</mark>, <mark>true</mark>, <mark>false</mark>: mỗi cái chỉ có một object duy nhất (<mark>nil.object_id</mark> luôn là <mark>8</mark>).
- Trong Rails, <mark>Current</mark> kế thừa <mark>ActiveSupport::CurrentAttributes</mark> trông giống singleton nhưng mỗi request có một bản riêng, được reset khi request kết thúc. Đây là cách Rails tránh nhược điểm "trạng thái toàn cục dùng chung" của Singleton.

```rb
# app/models/current.rb
class Current < ActiveSupport::CurrentAttributes
  attribute :user, :request_id
end

# trong controller
Current.user = authenticated_user
# trong model, mailer... cùng request
Current.user.name
```

#### Vì sao Singleton bị chê

Singleton nổi tiếng là "anti-pattern" trong nhiều team. Lý do:

1. **Trạng thái toàn cục.** Bất kỳ đoạn code nào cũng sửa được nó, lỗi ở một chỗ lộ ra ở chỗ khác rất xa.
2. **Phụ thuộc ẩn.** Đọc chữ ký <mark>def checkout(order)</mark> bạn không biết bên trong nó gọi <mark>AppConfig.instance</mark>. Phụ thuộc không hiện trên tham số.
3. **Khó test.** Test A sửa singleton, test B chạy sau nhận trạng thái bẩn. Test chạy song song càng tệ.

Cách giảm đau: vẫn để singleton làm giá trị mặc định, nhưng **truyền vào** qua tham số, như bài 1 đã nói về dependency injection.

```ruby
class PriceFormatter
  def initialize(config: AppConfig.instance) = @config = config
  def format(amount) = "#{amount} #{@config['currency']}"
end

puts PriceFormatter.new.format(50_000)

# trong test: truyền một Hash thay cho config thật
puts PriceFormatter.new(config: { "currency" => "USD" }).format(20)
```
```
50000 VND
20 USD
```

Hash cũng có method <mark>[]</mark> nên thay được cho <mark>AppConfig</mark>, đúng tinh thần duck typing.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Tài nguyên thật sự chỉ có một: cấu hình đọc lúc boot, connection pool, logger | Chỉ để "khỏi phải truyền tham số" |
| Object tốn kém khi tạo, cần dùng lại | Object có trạng thái thay đổi theo từng request hay từng user |
| Không có trạng thái, hoặc trạng thái chỉ đọc | Khi cần nhiều bản (multi-tenant, test song song) |

#### Tóm tắt

- Singleton = một instance duy nhất + một điểm truy cập toàn cục.
- Trong Ruby: <mark>include Singleton</mark>, hoặc đơn giản là một module, một hằng số đã <mark>freeze</mark>.
- Nhớ thread-safety nếu tự viết.
- Hạn chế trạng thái có thể sửa, và truyền singleton qua tham số để code dễ test.

Bài tiếp theo: **Factory Method**, khi code không nên tự quyết định tạo class nào.
