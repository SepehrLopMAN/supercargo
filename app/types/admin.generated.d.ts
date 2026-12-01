/* eslint-disable eslint-comments/disable-enable-pair */
/* eslint-disable eslint-comments/no-unlimited-disable */
/* eslint-disable */
import type * as AdminTypes from './admin.types.js';

export type InventoryItemsQueryVariables = AdminTypes.Exact<{
  ids: Array<AdminTypes.Scalars['ID']['input']> | AdminTypes.Scalars['ID']['input'];
  locations: AdminTypes.Scalars['Int']['input'];
}>;


export type InventoryItemsQuery = { nodes: Array<AdminTypes.Maybe<{ __typename: 'AbandonedCheckout' | 'AbandonedCheckoutLineItem' | 'Abandonment' | 'AddAllProductsOperation' | 'AdditionalFee' | 'AnalyticsAnnotation' | 'AnalyticsTarget' | 'App' | 'AppCatalog' | 'AppCredit' | 'AppInstallation' | 'AppPurchaseOneTime' | 'AppRevenueAttributionRecord' | 'AppSubscription' | 'AppUsageRecord' | 'Article' | 'BasicEvent' | 'Blog' | 'BulkOperation' | 'BusinessEntity' } | { __typename: 'CalculatedOrder' | 'CartTransform' | 'CashDrawer' | 'CashManagementCustomReasonCode' | 'CashManagementDefaultReasonCode' | 'CashManagementSystemReasonCode' | 'CashTrackingAdjustment' | 'CashTrackingSession' | 'CatalogCsvOperation' | 'Channel' | 'ChannelDefinition' | 'ChannelInformation' | 'CheckoutAndAccountsConfiguration' | 'CheckoutAndAccountsConfigurationOverride' | 'CheckoutProfile' | 'Collection' | 'CollectionConditionsSource' | 'CollectionSubCollectionsSource' | 'Comment' | 'CommentEvent' } | { __typename: 'Company' | 'CompanyAddress' | 'CompanyContact' | 'CompanyContactRole' | 'CompanyContactRoleAssignment' | 'CompanyLocation' | 'CompanyLocationCatalog' | 'CompanyLocationStaffMemberAssignment' | 'ConsentPolicy' | 'CurrencyExchangeAdjustment' | 'Customer' | 'CustomerAccountAppExtensionPage' | 'CustomerAccountNativePage' | 'CustomerPaymentMethod' | 'CustomerSegmentMembersQuery' | 'CustomerVisit' | 'DeliveryCarrierService' | 'DeliveryCondition' | 'DeliveryCountry' | 'DeliveryCustomization' } | { __typename: 'DeliveryLocationGroup' | 'DeliveryMethod' | 'DeliveryMethodDefinition' | 'DeliveryParticipant' | 'DeliveryProfile' | 'DeliveryProfileItem' | 'DeliveryPromiseParticipant' | 'DeliveryPromiseProvider' | 'DeliveryProvince' | 'DeliveryRateDefinition' | 'DeliveryZone' | 'DiscountAutomaticBxgy' | 'DiscountAutomaticNode' | 'DiscountCodeNode' | 'DiscountNode' | 'DiscountRedeemCodeBulkCreation' | 'Domain' | 'DraftOrder' | 'DraftOrderLineItem' | 'DraftOrderTag' } | { __typename: 'Duty' | 'ExchangeLineItem' | 'ExchangeV2' | 'ExternalVideo' | 'Fulfillment' | 'FulfillmentConstraintRule' | 'FulfillmentEvent' | 'FulfillmentHold' | 'FulfillmentLineItem' | 'FulfillmentOrder' | 'FulfillmentOrderDestination' | 'FulfillmentOrderLineItem' | 'FulfillmentOrderMerchantRequest' | 'GenericFile' | 'GiftCard' | 'GiftCardCashOutTransaction' | 'GiftCardCreditTransaction' | 'GiftCardDebitTransaction' | 'IdentityProviderSubject' | 'InventoryAdjustmentGroup' } | { __typename: 'InventoryItemMeasurement' | 'InventoryLevel' | 'InventoryPurchaseOrder' | 'InventoryPurchaseOrderLineItem' | 'InventoryQuantity' | 'InventoryShipment' | 'InventoryShipmentLineItem' | 'InventoryTransfer' | 'InventoryTransferLineItem' | 'LineItem' | 'LineItemGroup' | 'Location' | 'MailingAddress' | 'Market' | 'MarketCatalog' | 'MarketRegionCountry' | 'MarketRegionSubdivision' | 'MarketRelationship' | 'MarketWebPresence' | 'MarketingActivity' } | { __typename: 'MarketingEvent' | 'MediaImage' | 'Menu' | 'Metafield' | 'MetafieldDefinition' | 'Metaobject' | 'MetaobjectDefinition' | 'Model3d' | 'OnlineStoreTheme' | 'Order' | 'OrderAdjustment' | 'OrderAttributionDefinition' | 'OrderCancelJobResult' | 'OrderCreateMandatePaymentJobResult' | 'OrderDisputeSummary' | 'OrderEditSession' | 'OrderTransaction' | 'Page' | 'PaymentCustomization' | 'PaymentMandate' } | { __typename: 'PaymentSchedule' | 'PaymentTerms' | 'PaymentTermsTemplate' | 'PointOfSaleDevice' | 'PointOfSaleDevicePaymentSession' | 'PriceList' | 'Product' | 'ProductBundleOperation' | 'ProductDeleteOperation' | 'ProductDuplicateOperation' | 'ProductFeed' | 'ProductOption' | 'ProductOptionValue' | 'ProductSetOperation' | 'ProductTaxonomyNode' | 'ProductVariant' | 'ProductVariantComponent' | 'Publication' | 'PublicationResourceOperation' | 'QuantityPriceBreak' } | { __typename: 'Refund' | 'RefundShippingLine' | 'RequestedOrderEdit' | 'RequestedOrderEditLineItem' | 'Return' | 'ReturnLineItem' | 'ReturnPolicyProfile' | 'ReturnReasonDefinition' | 'ReturnableFulfillment' | 'ReverseDelivery' | 'ReverseDeliveryLineItem' | 'ReverseFulfillmentOrder' | 'ReverseFulfillmentOrderDisposition' | 'ReverseFulfillmentOrderLineItem' | 'Rollout' | 'RolloutTreatment' | 'SaleAdditionalFee' | 'SavedSearch' | 'ScriptTag' | 'Segment' } | { __typename: 'SellingPlan' | 'SellingPlanGroup' | 'ServerPixel' | 'ShippingLabel' | 'ShippingLabelPurchaseResult' | 'Shop' | 'ShopAddress' | 'ShopPolicy' | 'ShopifyPaymentsAccount' | 'ShopifyPaymentsBalanceTransaction' | 'ShopifyPaymentsBankAccount' | 'ShopifyPaymentsDispute' | 'ShopifyPaymentsDisputeEvidence' | 'ShopifyPaymentsDisputeFileUpload' | 'ShopifyPaymentsDisputeFulfillment' | 'ShopifyPaymentsPayout' | 'StaffMember' | 'StandardMetafieldDefinitionTemplate' | 'StoreCreditAccount' | 'StoreCreditAccountCreditTransaction' } | { __typename: 'StoreCreditAccountDebitRevertTransaction' | 'StoreCreditAccountDebitTransaction' | 'StorefrontAccessToken' | 'SubscriptionBillingAttempt' | 'SubscriptionContract' | 'SubscriptionDraft' | 'TaxonomyAttribute' | 'TaxonomyCategory' | 'TaxonomyChoiceListAttribute' | 'TaxonomyMeasurementAttribute' | 'TaxonomyValue' | 'TenderTransaction' | 'TransactionFee' | 'UnverifiedReturnLineItem' | 'UrlRedirect' | 'UrlRedirectImport' | 'Validation' | 'Video' | 'WebPixel' | 'WebhookSubscription' } | (
    { __typename: 'InventoryItem' }
    & Pick<AdminTypes.InventoryItem, 'id' | 'sku' | 'tracked'>
    & { unitCost?: AdminTypes.Maybe<Pick<AdminTypes.MoneyV2, 'amount' | 'currencyCode'>>, variant: (
      Pick<AdminTypes.ProductVariant, 'id' | 'displayName'>
      & { product: Pick<AdminTypes.Product, 'id' | 'vendor'> }
    ), inventoryLevels: { nodes: Array<{ location: Pick<AdminTypes.Location, 'id' | 'name'>, quantities: Array<Pick<AdminTypes.InventoryQuantity, 'name' | 'quantity'>> }>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage'> } }
  )>> };

export type InventoryItemNamesQueryVariables = AdminTypes.Exact<{
  ids: Array<AdminTypes.Scalars['ID']['input']> | AdminTypes.Scalars['ID']['input'];
}>;


export type InventoryItemNamesQuery = { nodes: Array<AdminTypes.Maybe<{ __typename: 'AbandonedCheckout' | 'AbandonedCheckoutLineItem' | 'Abandonment' | 'AddAllProductsOperation' | 'AdditionalFee' | 'AnalyticsAnnotation' | 'AnalyticsTarget' | 'App' | 'AppCatalog' | 'AppCredit' | 'AppInstallation' | 'AppPurchaseOneTime' | 'AppRevenueAttributionRecord' | 'AppSubscription' | 'AppUsageRecord' | 'Article' | 'BasicEvent' | 'Blog' | 'BulkOperation' | 'BusinessEntity' } | { __typename: 'CalculatedOrder' | 'CartTransform' | 'CashDrawer' | 'CashManagementCustomReasonCode' | 'CashManagementDefaultReasonCode' | 'CashManagementSystemReasonCode' | 'CashTrackingAdjustment' | 'CashTrackingSession' | 'CatalogCsvOperation' | 'Channel' | 'ChannelDefinition' | 'ChannelInformation' | 'CheckoutAndAccountsConfiguration' | 'CheckoutAndAccountsConfigurationOverride' | 'CheckoutProfile' | 'Collection' | 'CollectionConditionsSource' | 'CollectionSubCollectionsSource' | 'Comment' | 'CommentEvent' } | { __typename: 'Company' | 'CompanyAddress' | 'CompanyContact' | 'CompanyContactRole' | 'CompanyContactRoleAssignment' | 'CompanyLocation' | 'CompanyLocationCatalog' | 'CompanyLocationStaffMemberAssignment' | 'ConsentPolicy' | 'CurrencyExchangeAdjustment' | 'Customer' | 'CustomerAccountAppExtensionPage' | 'CustomerAccountNativePage' | 'CustomerPaymentMethod' | 'CustomerSegmentMembersQuery' | 'CustomerVisit' | 'DeliveryCarrierService' | 'DeliveryCondition' | 'DeliveryCountry' | 'DeliveryCustomization' } | { __typename: 'DeliveryLocationGroup' | 'DeliveryMethod' | 'DeliveryMethodDefinition' | 'DeliveryParticipant' | 'DeliveryProfile' | 'DeliveryProfileItem' | 'DeliveryPromiseParticipant' | 'DeliveryPromiseProvider' | 'DeliveryProvince' | 'DeliveryRateDefinition' | 'DeliveryZone' | 'DiscountAutomaticBxgy' | 'DiscountAutomaticNode' | 'DiscountCodeNode' | 'DiscountNode' | 'DiscountRedeemCodeBulkCreation' | 'Domain' | 'DraftOrder' | 'DraftOrderLineItem' | 'DraftOrderTag' } | { __typename: 'Duty' | 'ExchangeLineItem' | 'ExchangeV2' | 'ExternalVideo' | 'Fulfillment' | 'FulfillmentConstraintRule' | 'FulfillmentEvent' | 'FulfillmentHold' | 'FulfillmentLineItem' | 'FulfillmentOrder' | 'FulfillmentOrderDestination' | 'FulfillmentOrderLineItem' | 'FulfillmentOrderMerchantRequest' | 'GenericFile' | 'GiftCard' | 'GiftCardCashOutTransaction' | 'GiftCardCreditTransaction' | 'GiftCardDebitTransaction' | 'IdentityProviderSubject' | 'InventoryAdjustmentGroup' } | { __typename: 'InventoryItemMeasurement' | 'InventoryLevel' | 'InventoryPurchaseOrder' | 'InventoryPurchaseOrderLineItem' | 'InventoryQuantity' | 'InventoryShipment' | 'InventoryShipmentLineItem' | 'InventoryTransfer' | 'InventoryTransferLineItem' | 'LineItem' | 'LineItemGroup' | 'Location' | 'MailingAddress' | 'Market' | 'MarketCatalog' | 'MarketRegionCountry' | 'MarketRegionSubdivision' | 'MarketRelationship' | 'MarketWebPresence' | 'MarketingActivity' } | { __typename: 'MarketingEvent' | 'MediaImage' | 'Menu' | 'Metafield' | 'MetafieldDefinition' | 'Metaobject' | 'MetaobjectDefinition' | 'Model3d' | 'OnlineStoreTheme' | 'Order' | 'OrderAdjustment' | 'OrderAttributionDefinition' | 'OrderCancelJobResult' | 'OrderCreateMandatePaymentJobResult' | 'OrderDisputeSummary' | 'OrderEditSession' | 'OrderTransaction' | 'Page' | 'PaymentCustomization' | 'PaymentMandate' } | { __typename: 'PaymentSchedule' | 'PaymentTerms' | 'PaymentTermsTemplate' | 'PointOfSaleDevice' | 'PointOfSaleDevicePaymentSession' | 'PriceList' | 'Product' | 'ProductBundleOperation' | 'ProductDeleteOperation' | 'ProductDuplicateOperation' | 'ProductFeed' | 'ProductOption' | 'ProductOptionValue' | 'ProductSetOperation' | 'ProductTaxonomyNode' | 'ProductVariant' | 'ProductVariantComponent' | 'Publication' | 'PublicationResourceOperation' | 'QuantityPriceBreak' } | { __typename: 'Refund' | 'RefundShippingLine' | 'RequestedOrderEdit' | 'RequestedOrderEditLineItem' | 'Return' | 'ReturnLineItem' | 'ReturnPolicyProfile' | 'ReturnReasonDefinition' | 'ReturnableFulfillment' | 'ReverseDelivery' | 'ReverseDeliveryLineItem' | 'ReverseFulfillmentOrder' | 'ReverseFulfillmentOrderDisposition' | 'ReverseFulfillmentOrderLineItem' | 'Rollout' | 'RolloutTreatment' | 'SaleAdditionalFee' | 'SavedSearch' | 'ScriptTag' | 'Segment' } | { __typename: 'SellingPlan' | 'SellingPlanGroup' | 'ServerPixel' | 'ShippingLabel' | 'ShippingLabelPurchaseResult' | 'Shop' | 'ShopAddress' | 'ShopPolicy' | 'ShopifyPaymentsAccount' | 'ShopifyPaymentsBalanceTransaction' | 'ShopifyPaymentsBankAccount' | 'ShopifyPaymentsDispute' | 'ShopifyPaymentsDisputeEvidence' | 'ShopifyPaymentsDisputeFileUpload' | 'ShopifyPaymentsDisputeFulfillment' | 'ShopifyPaymentsPayout' | 'StaffMember' | 'StandardMetafieldDefinitionTemplate' | 'StoreCreditAccount' | 'StoreCreditAccountCreditTransaction' } | { __typename: 'StoreCreditAccountDebitRevertTransaction' | 'StoreCreditAccountDebitTransaction' | 'StorefrontAccessToken' | 'SubscriptionBillingAttempt' | 'SubscriptionContract' | 'SubscriptionDraft' | 'TaxonomyAttribute' | 'TaxonomyCategory' | 'TaxonomyChoiceListAttribute' | 'TaxonomyMeasurementAttribute' | 'TaxonomyValue' | 'TenderTransaction' | 'TransactionFee' | 'UnverifiedReturnLineItem' | 'UrlRedirect' | 'UrlRedirectImport' | 'Validation' | 'Video' | 'WebPixel' | 'WebhookSubscription' } | (
    { __typename: 'InventoryItem' }
    & Pick<AdminTypes.InventoryItem, 'id' | 'sku'>
    & { variant: (
      Pick<AdminTypes.ProductVariant, 'title'>
      & { product: Pick<AdminTypes.Product, 'title' | 'vendor'> }
    ) }
  )>> };

export type InventoryItemCostUpdateMutationVariables = AdminTypes.Exact<{
  id: AdminTypes.Scalars['ID']['input'];
  input: AdminTypes.InventoryItemInput;
}>;


export type InventoryItemCostUpdateMutation = { inventoryItemUpdate?: AdminTypes.Maybe<{ inventoryItem?: AdminTypes.Maybe<(
      Pick<AdminTypes.InventoryItem, 'id'>
      & { unitCost?: AdminTypes.Maybe<Pick<AdminTypes.MoneyV2, 'amount' | 'currencyCode'>> }
    )>, userErrors: Array<Pick<AdminTypes.UserError, 'field' | 'message'>> }> };

export type PurchaseOrdersQueryVariables = AdminTypes.Exact<{
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
  lines: AdminTypes.Scalars['Int']['input'];
}>;


export type PurchaseOrdersQuery = { inventoryPurchaseOrders: { nodes: Array<(
      Pick<AdminTypes.InventoryPurchaseOrder, 'id' | 'name' | 'status' | 'currency' | 'dateCreated' | 'orderedAt'>
      & { origin?: AdminTypes.Maybe<Pick<AdminTypes.InventorySupplierSnapshot, 'supplierName'>>, lineItems: { nodes: Array<(
          Pick<AdminTypes.InventoryPurchaseOrderLineItem, 'id' | 'title' | 'variantTitle' | 'supplierSku' | 'totalQuantity'>
          & { unitCost?: AdminTypes.Maybe<Pick<AdminTypes.MoneyV2, 'amount' | 'currencyCode'>>, inventoryItem?: AdminTypes.Maybe<Pick<AdminTypes.InventoryItem, 'id' | 'sku'>> }
        )>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } }
    )>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } };

export type PurchaseOrderLinesQueryVariables = AdminTypes.Exact<{
  id: AdminTypes.Scalars['ID']['input'];
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
}>;


export type PurchaseOrderLinesQuery = { inventoryPurchaseOrder?: AdminTypes.Maybe<{ lineItems: { nodes: Array<(
        Pick<AdminTypes.InventoryPurchaseOrderLineItem, 'id' | 'title' | 'variantTitle' | 'supplierSku' | 'totalQuantity'>
        & { unitCost?: AdminTypes.Maybe<Pick<AdminTypes.MoneyV2, 'amount' | 'currencyCode'>>, inventoryItem?: AdminTypes.Maybe<Pick<AdminTypes.InventoryItem, 'id' | 'sku'>> }
      )>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } }> };

export type PurchaseOrdersByIdQueryVariables = AdminTypes.Exact<{
  ids: Array<AdminTypes.Scalars['ID']['input']> | AdminTypes.Scalars['ID']['input'];
  lines: AdminTypes.Scalars['Int']['input'];
}>;


export type PurchaseOrdersByIdQuery = { nodes: Array<AdminTypes.Maybe<(
    Pick<AdminTypes.InventoryPurchaseOrder, 'id' | 'name' | 'status' | 'currency' | 'dateCreated' | 'orderedAt'>
    & { origin?: AdminTypes.Maybe<Pick<AdminTypes.InventorySupplierSnapshot, 'supplierName'>>, lineItems: { nodes: Array<(
        Pick<AdminTypes.InventoryPurchaseOrderLineItem, 'id' | 'title' | 'variantTitle' | 'supplierSku' | 'totalQuantity'>
        & { unitCost?: AdminTypes.Maybe<Pick<AdminTypes.MoneyV2, 'amount' | 'currencyCode'>>, inventoryItem?: AdminTypes.Maybe<Pick<AdminTypes.InventoryItem, 'id' | 'sku'>> }
      )>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } }
  )>> };

export type PurchaseOrderSummariesQueryVariables = AdminTypes.Exact<{
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
}>;


export type PurchaseOrderSummariesQuery = { inventoryPurchaseOrders: { nodes: Array<(
      Pick<AdminTypes.InventoryPurchaseOrder, 'id' | 'name' | 'status' | 'currency' | 'dateCreated' | 'orderedAt'>
      & { origin?: AdminTypes.Maybe<Pick<AdminTypes.InventorySupplierSnapshot, 'supplierName'>> }
    )>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } };

export type PurchaseOrderSuppliersQueryVariables = AdminTypes.Exact<{
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
}>;


export type PurchaseOrderSuppliersQuery = { inventoryPurchaseOrders: { nodes: Array<{ origin?: AdminTypes.Maybe<Pick<AdminTypes.InventorySupplierSnapshot, 'supplierName'>> }>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } };

export type PurchaseOrderTransfersQueryVariables = AdminTypes.Exact<{
  id: AdminTypes.Scalars['ID']['input'];
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
  shipments: AdminTypes.Scalars['Int']['input'];
}>;


export type PurchaseOrderTransfersQuery = { inventoryPurchaseOrder?: AdminTypes.Maybe<{ transfers: { nodes: Array<(
        Pick<AdminTypes.InventoryTransfer, 'id' | 'name' | 'status'>
        & { shipments: { nodes: Array<Pick<AdminTypes.InventoryShipment, 'id' | 'name' | 'status'>>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } }
      )>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } }> };

export type TransferShipmentsQueryVariables = AdminTypes.Exact<{
  id: AdminTypes.Scalars['ID']['input'];
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
}>;


export type TransferShipmentsQuery = { inventoryTransfer?: AdminTypes.Maybe<{ shipments: { nodes: Array<Pick<AdminTypes.InventoryShipment, 'id' | 'name' | 'status'>>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } }> };

export type ShipmentLinesQueryVariables = AdminTypes.Exact<{
  id: AdminTypes.Scalars['ID']['input'];
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
}>;


export type ShipmentLinesQuery = { inventoryShipment?: AdminTypes.Maybe<{ lineItems?: AdminTypes.Maybe<{ nodes: Array<(
        Pick<AdminTypes.InventoryShipmentLineItem, 'id' | 'quantity' | 'acceptedQuantity' | 'rejectedQuantity' | 'unreceivedQuantity'>
        & { inventoryItem?: AdminTypes.Maybe<Pick<AdminTypes.InventoryItem, 'id'>> }
      )>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> }> }> };

export type ShopNameQueryVariables = AdminTypes.Exact<{ [key: string]: never; }>;


export type ShopNameQuery = { shop: Pick<AdminTypes.Shop, 'name'> };

export type ShopCurrencyQueryVariables = AdminTypes.Exact<{ [key: string]: never; }>;


export type ShopCurrencyQuery = { shop: Pick<AdminTypes.Shop, 'currencyCode'> };

export type VariantsByVendorQueryVariables = AdminTypes.Exact<{
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
  query: AdminTypes.Scalars['String']['input'];
}>;


export type VariantsByVendorQuery = { productVariants: { nodes: Array<(
      Pick<AdminTypes.ProductVariant, 'title'>
      & { product: Pick<AdminTypes.Product, 'title' | 'vendor'>, inventoryItem: Pick<AdminTypes.InventoryItem, 'id' | 'sku'> }
    )>, pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> } };

export type ProductVendorsQueryVariables = AdminTypes.Exact<{
  first: AdminTypes.Scalars['Int']['input'];
  after?: AdminTypes.InputMaybe<AdminTypes.Scalars['String']['input']>;
}>;


export type ProductVendorsQuery = { productVendors?: AdminTypes.Maybe<(
    Pick<AdminTypes.StringConnection, 'nodes'>
    & { pageInfo: Pick<AdminTypes.PageInfo, 'hasNextPage' | 'endCursor'> }
  )> };

interface GeneratedQueryTypes {
  "#graphql\n  query InventoryItems($ids: [ID!]!, $locations: Int!) {\n    nodes(ids: $ids) {\n      __typename\n      ... on InventoryItem {\n        id\n        sku\n        tracked\n        unitCost {\n          amount\n          currencyCode\n        }\n        variant {\n          id\n          displayName\n          product {\n            id\n            vendor\n          }\n        }\n        inventoryLevels(first: $locations) {\n          nodes {\n            location {\n              id\n              name\n            }\n            quantities(names: [\"available\", \"on_hand\", \"incoming\"]) {\n              name\n              quantity\n            }\n          }\n          pageInfo {\n            hasNextPage\n          }\n        }\n      }\n    }\n  }\n": {return: InventoryItemsQuery, variables: InventoryItemsQueryVariables},
  "#graphql\n  query InventoryItemNames($ids: [ID!]!) {\n    nodes(ids: $ids) {\n      __typename\n      ... on InventoryItem {\n        id\n        sku\n        variant {\n          title\n          product {\n            title\n            vendor\n          }\n        }\n      }\n    }\n  }\n": {return: InventoryItemNamesQuery, variables: InventoryItemNamesQueryVariables},
  "#graphql\n  query PurchaseOrders($first: Int!, $after: String, $lines: Int!) {\n    inventoryPurchaseOrders(first: $first, after: $after) {\n      nodes {\n        id\n        name\n        status\n        currency\n        dateCreated\n        orderedAt\n        origin {\n          supplierName\n        }\n        lineItems(first: $lines) {\n          nodes {\n            id\n            title\n            variantTitle\n            supplierSku\n            totalQuantity\n            unitCost {\n              amount\n              currencyCode\n            }\n            inventoryItem {\n              id\n              sku\n            }\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": {return: PurchaseOrdersQuery, variables: PurchaseOrdersQueryVariables},
  "#graphql\n  query PurchaseOrderLines($id: ID!, $first: Int!, $after: String) {\n    inventoryPurchaseOrder(id: $id) {\n      lineItems(first: $first, after: $after) {\n        nodes {\n          id\n          title\n          variantTitle\n          supplierSku\n          totalQuantity\n          unitCost {\n            amount\n            currencyCode\n          }\n          inventoryItem {\n            id\n            sku\n          }\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n": {return: PurchaseOrderLinesQuery, variables: PurchaseOrderLinesQueryVariables},
  "#graphql\n  query PurchaseOrdersById($ids: [ID!]!, $lines: Int!) {\n    nodes(ids: $ids) {\n      ... on InventoryPurchaseOrder {\n        id\n        name\n        status\n        currency\n        dateCreated\n        orderedAt\n        origin {\n          supplierName\n        }\n        lineItems(first: $lines) {\n          nodes {\n            id\n            title\n            variantTitle\n            supplierSku\n            totalQuantity\n            unitCost {\n              amount\n              currencyCode\n            }\n            inventoryItem {\n              id\n              sku\n            }\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n    }\n  }\n": {return: PurchaseOrdersByIdQuery, variables: PurchaseOrdersByIdQueryVariables},
  "#graphql\n  query PurchaseOrderSummaries($first: Int!, $after: String) {\n    inventoryPurchaseOrders(first: $first, after: $after) {\n      nodes {\n        id\n        name\n        status\n        currency\n        dateCreated\n        orderedAt\n        origin {\n          supplierName\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": {return: PurchaseOrderSummariesQuery, variables: PurchaseOrderSummariesQueryVariables},
  "#graphql\n  query PurchaseOrderSuppliers($first: Int!, $after: String) {\n    inventoryPurchaseOrders(first: $first, after: $after) {\n      nodes {\n        origin {\n          supplierName\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": {return: PurchaseOrderSuppliersQuery, variables: PurchaseOrderSuppliersQueryVariables},
  "#graphql\n  query PurchaseOrderTransfers($id: ID!, $first: Int!, $after: String, $shipments: Int!) {\n    inventoryPurchaseOrder(id: $id) {\n      transfers(first: $first, after: $after) {\n        nodes {\n          id\n          name\n          status\n          shipments(first: $shipments) {\n            nodes {\n              id\n              name\n              status\n            }\n            pageInfo {\n              hasNextPage\n              endCursor\n            }\n          }\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n": {return: PurchaseOrderTransfersQuery, variables: PurchaseOrderTransfersQueryVariables},
  "#graphql\n  query TransferShipments($id: ID!, $first: Int!, $after: String) {\n    inventoryTransfer(id: $id) {\n      shipments(first: $first, after: $after) {\n        nodes {\n          id\n          name\n          status\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n": {return: TransferShipmentsQuery, variables: TransferShipmentsQueryVariables},
  "#graphql\n  query ShipmentLines($id: ID!, $first: Int!, $after: String) {\n    inventoryShipment(id: $id) {\n      lineItems(first: $first, after: $after) {\n        nodes {\n          id\n          quantity\n          acceptedQuantity\n          rejectedQuantity\n          unreceivedQuantity\n          inventoryItem {\n            id\n          }\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n": {return: ShipmentLinesQuery, variables: ShipmentLinesQueryVariables},
  "#graphql\n  query ShopName {\n    shop {\n      name\n    }\n  }\n": {return: ShopNameQuery, variables: ShopNameQueryVariables},
  "#graphql\n  query ShopCurrency {\n    shop {\n      currencyCode\n    }\n  }\n": {return: ShopCurrencyQuery, variables: ShopCurrencyQueryVariables},
  "#graphql\n  query VariantsByVendor($first: Int!, $after: String, $query: String!) {\n    productVariants(first: $first, after: $after, query: $query) {\n      nodes {\n        title\n        product {\n          title\n          vendor\n        }\n        inventoryItem {\n          id\n          sku\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": {return: VariantsByVendorQuery, variables: VariantsByVendorQueryVariables},
  "#graphql\n  query ProductVendors($first: Int!, $after: String) {\n    productVendors(first: $first, after: $after) {\n      nodes\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": {return: ProductVendorsQuery, variables: ProductVendorsQueryVariables},
}

interface GeneratedMutationTypes {
  "#graphql\n  mutation InventoryItemCostUpdate($id: ID!, $input: InventoryItemInput!) {\n    inventoryItemUpdate(id: $id, input: $input) {\n      inventoryItem {\n        id\n        unitCost {\n          amount\n          currencyCode\n        }\n      }\n      userErrors {\n        field\n        message\n      }\n    }\n  }\n": {return: InventoryItemCostUpdateMutation, variables: InventoryItemCostUpdateMutationVariables},
}
declare module '@shopify/admin-api-client' {
  type InputMaybe<T> = AdminTypes.InputMaybe<T>;
  interface AdminQueries extends GeneratedQueryTypes {}
  interface AdminMutations extends GeneratedMutationTypes {}
}
