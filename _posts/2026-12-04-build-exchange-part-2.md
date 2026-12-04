---
layout: post
title:  "271. Xây dựng sàn giao dịch (Ví, số dư & sổ cái)."
date:   2026-12-04 15:01:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_271/exchange-ledger.png
series: build-exchange
---
Một sàn có thể khớp lệnh chậm một chút, nhưng **không được phép sai tiền**. Vì vậy trước khi nói tới lệnh hay khớp lệnh, chúng ta làm phần ví: lưu số dư thế nào, thay đổi số dư thế nào để không bao giờ âm, không bao giờ mất dấu.

#### Available và locked

Mỗi người dùng có một **account** cho mỗi tài sản, với 2 con số:
- **available**: số dư dùng được (đặt lệnh, rút tiền).
- **locked**: số dư đang bị treo cho các lệnh chưa khớp xong.

Khi đặt lệnh mua 0.5 BTC giá 60000, sàn chuyển 30000 USDT từ available sang locked. Nhờ vậy người dùng không thể dùng cùng một khoản tiền cho 2 lệnh, và khi lệnh khớp thì tiền chắc chắn đã có sẵn.

#### Migration

```ruby
# db/migrate/20261204000001_create_wallets.rb

class CreateWallets < ActiveRecord::Migration[8.1]
  def change
    create_table :users do |t|
      t.string :email, null: false, index: { unique: true }
      t.string :api_token, null: false, index: { unique: true }
      t.boolean :system, null: false, default: false
      t.timestamps
    end

    create_table :assets do |t|
      t.string :code, null: false, index: { unique: true }
      t.integer :precision, null: false
      t.timestamps
    end

    create_table :accounts do |t|
      t.references :user, null: false, foreign_key: true
      t.references :asset, null: false, foreign_key: true
      t.decimal :available, precision: 36, scale: 18, null: false, default: 0
      t.decimal :locked, precision: 36, scale: 18, null: false, default: 0
      t.timestamps
      t.index [:user_id, :asset_id], unique: true
      t.check_constraint "available >= 0", name: "available_not_negative"
      t.check_constraint "locked >= 0", name: "locked_not_negative"
    end

    create_table :ledger_entries do |t|
      t.references :account, null: false, foreign_key: true
      t.string :balance, null: false # available | locked
      t.decimal :amount, precision: 36, scale: 18, null: false
      t.string :kind, null: false # deposit, withdrawal, lock, unlock, trade, fee
      t.references :reference, polymorphic: true
      t.datetime :created_at, null: false
    end
  end
end
```
- <mark>decimal(36, 18)</mark>: 18 chữ số thập phân là đủ cho hầu hết tài sản (ETH có 18 chữ số).
- <mark>check_constraint</mark>: đây là **lớp bảo vệ cuối cùng**. Dù code có bug thế nào, database cũng từ chối mọi câu lệnh làm số dư âm.
- <mark>assets.precision</mark>: số chữ số thập phân của tài sản, ví dụ BTC là 8, USDT ở đây là 6.
- <mark>ledger_entries</mark>: sổ cái, chỉ thêm vào, không bao giờ sửa hay xóa. <mark>reference</mark> trỏ tới thứ gây ra thay đổi (lệnh, trade).

```sh
bin/rails db:migrate
```

#### Models

```ruby
# app/models/user.rb

class User < ApplicationRecord
  has_secure_token :api_token
  has_many :accounts
  has_many :orders

  # Tài khoản nhận phí giao dịch của sàn
  def self.fee_collector
    find_or_create_by!(email: "fees@exchange.local") { |u| u.system = true }
  end

  def account_for(asset)
    accounts.find_or_create_by!(asset:)
  end
end
```
<mark>has_secure_token</mark> tự sinh một token ngẫu nhiên khi tạo user. Phí giao dịch sau này sẽ được cộng vào account của một user hệ thống, để tiền phí cũng nằm trong sổ cái như mọi khoản khác.

```ruby
# app/models/asset.rb

class Asset < ApplicationRecord
  validates :code, presence: true, uniqueness: true
  validates :precision, numericality: { only_integer: true, in: 0..18 }

  # Làm tròn xuống theo số chữ số thập phân của tài sản
  def floor(amount)
    amount.round(precision, :down)
  end
end
```

```ruby
# app/models/account.rb

class Account < ApplicationRecord
  belongs_to :user
  belongs_to :asset
  has_many :ledger_entries

  def total = available + locked

  def as_api = { asset: asset.code, available:, locked: }
end
```

```ruby
# app/models/ledger_entry.rb

class LedgerEntry < ApplicationRecord
  belongs_to :account
  belongs_to :reference, polymorphic: true, optional: true
end
```

#### Sổ cái

Quy tắc của project: **không ai được sửa trực tiếp cột available hay locked**. Mọi thay đổi số dư đều đi qua class <mark>Ledger</mark>:

```ruby
# app/models/ledger.rb

# Mọi thay đổi số dư đều đi qua đây.
#
#   Ledger.post do |l|
#     l.add(account, :available, -10, :lock, order)
#     l.add(account, :locked,     10, :lock, order)
#   end
#
# Thay đổi được gom lại, rồi ghi theo thứ tự account id tăng dần
# để hai transaction không bao giờ lock chéo nhau (deadlock).
class Ledger
  class InsufficientFunds < StandardError; end

  Change = Data.define(:account, :balance, :amount, :kind, :reference)

  def self.post(&)
    ledger = new
    ActiveRecord::Base.transaction do
      yield ledger
      ledger.commit!
    end
  end

  def initialize
    @changes = []
  end

  def add(account, balance, amount, kind, reference = nil)
    raise ArgumentError, "balance must be :available or :locked" unless %i[available locked].include?(balance)
    return if amount.zero?

    @changes << Change.new(account:, balance:, amount: BigDecimal(amount.to_s), kind:, reference:)
  end

  # Chuyển từ available sang locked (khi đặt lệnh)
  def lock(account, amount, reference)
    add(account, :available, -amount, :lock, reference)
    add(account, :locked, amount, :lock, reference)
  end

  # Trả lại phần còn lock (khi hủy lệnh / lệnh khớp xong)
  def unlock(account, amount, reference)
    add(account, :locked, -amount, :unlock, reference)
    add(account, :available, amount, :unlock, reference)
  end

  def commit!
    @changes.group_by(&:account).sort_by { |account, _| account.id }.each do |account, changes|
      delta = changes.group_by(&:balance).transform_values { |cs| cs.sum(&:amount) }
      # UPDATE ... SET available = available + x: cộng trừ ngay trong DB, không đọc rồi ghi lại.
      # Nếu số dư âm, check constraint sẽ raise ActiveRecord::StatementInvalid.
      Account.where(id: account.id).update_all(
        ["available = available + ?, locked = locked + ?, updated_at = ?",
         delta.fetch(:available, 0), delta.fetch(:locked, 0), Time.current]
      )
    rescue ActiveRecord::StatementInvalid => e
      # Không query thêm ở đây: transaction đã bị PostgreSQL hủy sau lỗi
      raise InsufficientFunds, "insufficient balance" if e.cause.is_a?(PG::CheckViolation)
      raise
    end

    now = Time.current
    LedgerEntry.insert_all!(@changes.map { |c|
      { account_id: c.account.id, balance: c.balance.to_s, amount: c.amount, kind: c.kind.to_s,
        reference_type: c.reference&.class&.base_class&.name, reference_id: c.reference&.id, created_at: now }
    }) if @changes.any?
    @changes.clear
  end
end
```

Có 4 ý quan trọng trong đoạn code này.

**1. Cộng trừ ngay trong câu UPDATE.** Cách viết dễ gặp nhưng sai:
```ruby
account.available -= 100
account.save!
```
Hai request chạy song song cùng đọc ra available = 150, cùng trừ 100, cùng ghi lại 50. Người dùng tiêu 200 mà chỉ bị trừ 100. Viết <mark>SET available = available - 100</mark> thì PostgreSQL tự lock dòng đó, request thứ hai phải chờ và thấy số dư mới.

**2. Để database chặn số dư âm.** Không cần <mark>SELECT</mark> ra kiểm tra trước. Cứ trừ, nếu không đủ tiền thì check constraint báo lỗi <mark>PG::CheckViolation</mark>, cả transaction rollback, chúng ta đổi lỗi đó thành <mark>InsufficientFunds</mark>. Lưu ý: sau lỗi này transaction đã bị hủy, mọi câu query tiếp theo trong transaction đều lỗi <mark>InFailedSqlTransaction</mark>. Vì vậy trong <mark>rescue</mark> không được query thêm gì, kể cả <mark>account.asset.code</mark>.

**3. Ghi theo thứ tự account id.** Sau này một lần khớp lệnh sẽ sửa 6 account cùng lúc (người mua, người bán, tài khoản phí). Nếu transaction A sửa account 1 rồi tới 2, còn transaction B sửa 2 rồi tới 1, hai bên sẽ chờ nhau mãi (deadlock). Sắp xếp theo id thì mọi transaction lock theo cùng một thứ tự, không bao giờ chờ vòng tròn.

**4. Mọi thay đổi đều có bút toán.** Số dư của một account luôn phải bằng tổng các dòng <mark>ledger_entries</mark> của nó. Bài cuối sẽ viết task đối soát dựa trên điều này. Với các thao tác chuyển nội bộ như lock, unlock, khớp lệnh, tổng các bút toán của một tài sản luôn bằng 0: tiền chỉ di chuyển, không tự sinh ra hay mất đi.

#### API

Xác thực đơn giản bằng token trong header <mark>Authorization: Bearer ...</mark>:

```ruby
# app/controllers/application_controller.rb

class ApplicationController < ActionController::API
  include ActionController::HttpAuthentication::Token::ControllerMethods

  rescue_from(ActiveRecord::RecordNotFound) { render json: { error: "not found" }, status: :not_found }

  private

  attr_reader :current_user

  def authenticate!
    @current_user = authenticate_with_http_token { |token, _| User.find_by(api_token: token) }
    render json: { error: "unauthorized" }, status: :unauthorized unless @current_user
  end

  def decimal_param(key)
    value = params[key]
    BigDecimal(value.to_s) if value.present?
  rescue ArgumentError
    nil
  end
end
```
<mark>decimal_param</mark> đọc số từ request thành <mark>BigDecimal</mark>. Client nên gửi số dạng chuỗi (<mark>"0.1"</mark>) thay vì số JSON (<mark>0.1</mark>) để không bị float làm sai ngay từ phía client.

```ruby
# app/controllers/users_controller.rb

class UsersController < ApplicationController
  # Đăng ký đơn giản: trả về API token
  def create
    user = User.create!(email: params.require(:email))
    render json: { id: user.id, email: user.email, api_token: user.api_token }, status: :created
  end
end
```

```ruby
# app/controllers/deposits_controller.rb

# Nạp tiền giả lập để thực hành. Sàn thật sẽ nhận tiền từ blockchain hoặc ngân hàng.
class DepositsController < ApplicationController
  before_action :authenticate!

  def create
    asset = Asset.find_by!(code: params.require(:asset))
    amount = decimal_param(:amount)
    return render json: { error: "amount must be positive" }, status: :unprocessable_content unless amount&.positive?

    account = current_user.account_for(asset)
    Ledger.post { it.add(account, :available, asset.floor(amount), :deposit) }
    render json: account.reload.as_api, status: :created
  end
end
```

```ruby
# app/controllers/withdrawals_controller.rb

class WithdrawalsController < ApplicationController
  before_action :authenticate!

  def create
    asset = Asset.find_by!(code: params.require(:asset))
    amount = decimal_param(:amount)
    return render json: { error: "amount must be positive" }, status: :unprocessable_content unless amount&.positive?

    account = current_user.account_for(asset)
    Ledger.post { it.add(account, :available, -asset.floor(amount), :withdrawal) }
    render json: account.reload.as_api, status: :created
  rescue Ledger::InsufficientFunds => e
    render json: { error: e.message }, status: :unprocessable_content
  end
end
```

```ruby
# app/controllers/balances_controller.rb

class BalancesController < ApplicationController
  before_action :authenticate!

  def index
    render json: current_user.accounts.includes(:asset).order(:asset_id).map(&:as_api)
  end
end
```

```ruby
# config/routes.rb

Rails.application.routes.draw do
  get "up" => "rails/health#show", as: :rails_health_check

  resources :users, only: :create
  resources :balances, only: :index
  resources :deposits, only: :create
  resources :withdrawals, only: :create
end
```

Thêm 2 tài sản vào seed:
```ruby
# db/seeds.rb

btc = Asset.find_or_create_by!(code: "BTC") { it.precision = 8 }
usdt = Asset.find_or_create_by!(code: "USDT") { it.precision = 6 }
```
```sh
bin/rails db:seed
```

#### Test

Gõ curl với header và JSON khá dài, nên tôi viết một script nhỏ <mark>api.sh</mark> đặt ở thư mục gốc của project (nhớ <mark>chmod +x api.sh</mark>). Các bài sau đều dùng script này:
```bash
#!/bin/bash
# api.sh
# usage: TOKEN=... ./api.sh METHOD PATH [JSON]
args=(-s -X "$1" "${API_URL:-http://localhost:3000}$2" -H "Content-Type: application/json")
[ -n "$TOKEN" ] && args+=(-H "Authorization: Bearer $TOKEN")
[ -n "$3" ] && args+=(-d "$3")
curl "${args[@]}"; echo
```
Dòng đầu <mark>#!/bin/bash</mark> gọi là shebang: khi chạy <mark>./api.sh</mark>, hệ điều hành đọc dòng này để biết phải dùng chương trình nào thực thi file, ở đây là bash. Không có nó thì shell hiện tại (ví dụ zsh) sẽ tự chạy file, và cú pháp riêng của bash như mảng <mark>args=(...)</mark> có thể không chạy đúng. Vì vậy shebang luôn phải nằm ở dòng 1, tên file đặt ở dòng 2.

Start server bằng <mark>bin/rails s</mark>, rồi đăng ký và nạp tiền:
```sh
./api.sh POST /users '{"email":"alice@example.com"}'
```
```json
{"id":1,"email":"alice@example.com","api_token":"B3vnLq..."}
```
```sh
export TOKEN=B3vnLq...
./api.sh POST /deposits '{"asset":"BTC","amount":"1.5"}'
```
```json
{"asset":"BTC","available":"1.5","locked":"0.0"}
```
Rút quá số dư:
```sh
./api.sh POST /withdrawals '{"asset":"BTC","amount":"5"}'
```
```json
{"error":"insufficient balance"}
```
Câu UPDATE đã bị check constraint chặn lại, số dư vẫn nguyên. Để ý là số trong JSON được trả về dạng chuỗi: Rails tự serialize <mark>BigDecimal</mark> thành string, đúng thứ chúng ta cần.

Bài tiếp theo sẽ tạo market và cho người dùng đặt lệnh.
