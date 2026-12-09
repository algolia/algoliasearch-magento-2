<?php

namespace Algolia\AlgoliaSearch\Block;

use Algolia\AlgoliaSearch\Helper\ConfigHelper;
use Algolia\AlgoliaSearch\Helper\Configuration\AutocompleteHelper;
use Algolia\AlgoliaSearch\Helper\Configuration\InstantSearchHelper;
use Algolia\AlgoliaSearch\Helper\Configuration\MerchandisingStudioHelper;
use Algolia\AlgoliaSearch\Helper\Configuration\PersonalizationHelper;
use Algolia\AlgoliaSearch\Helper\Configuration\QueueHelper;
use Algolia\AlgoliaSearch\Helper\Data as CoreHelper;
use Algolia\AlgoliaSearch\Helper\Entity\CategoryHelper;
use Algolia\AlgoliaSearch\Helper\Entity\ProductHelper;
use Algolia\AlgoliaSearch\Helper\Entity\SuggestionHelper;
use Algolia\AlgoliaSearch\Helper\LandingPageHelper;
use Algolia\AlgoliaSearch\Model\LandingPage as LandingPageModel;
use Algolia\AlgoliaSearch\Registry\CurrentCategory;
use Algolia\AlgoliaSearch\Registry\CurrentProduct;
use Algolia\AlgoliaSearch\Service\AlgoliaConnector;
use Algolia\AlgoliaSearch\Service\Category\CategoryPathProvider;
use Algolia\AlgoliaSearch\Service\CompositionsFetcher;
use Algolia\AlgoliaSearch\Service\Product\PriceKeyResolver;
use Algolia\AlgoliaSearch\Service\Product\SortingTransformer;
use Magento\Catalog\Api\Data\CategoryInterface;
use Magento\Catalog\Api\Data\ProductInterface;
use Magento\Checkout\Model\Session as CheckoutSession;
use Magento\Customer\Model\Context as CustomerContext;
use Magento\Framework\App\ActionInterface;
use Magento\Framework\App\Http\Context as HttpContext;
use Magento\Framework\Currency\Exception\CurrencyException;
use Magento\Framework\Data\CollectionDataSourceInterface;
use Magento\Framework\Data\Form\FormKey;
use Magento\Framework\Exception\LocalizedException;
use Magento\Framework\Exception\NoSuchEntityException;
use Magento\Framework\Locale\Currency;
use Magento\Framework\Locale\Format;
use Magento\Framework\Stdlib\DateTime\DateTime;
use Magento\Framework\Url\Helper\Data as UrlHelper;
use Magento\Framework\View\Element\Template;
use Magento\Sales\Model\Order;
use Magento\Search\Helper\Data as CatalogSearchHelper;
use Magento\Store\Api\Data\StoreInterface;

class Algolia extends Template implements CollectionDataSourceInterface
{
    public function __construct(
        protected ConfigHelper              $config,
        protected AutocompleteHelper        $autocompleteConfig,
        protected InstantSearchHelper       $instantSearchConfig,
        protected PersonalizationHelper     $personalizationHelper,
        protected QueueHelper               $queueHelper,
        protected MerchandisingStudioHelper $merchandisingStudioHelper,
        protected CompositionsFetcher       $compositionsFetcher,
        protected CatalogSearchHelper       $catalogSearchHelper,
        protected ProductHelper             $productHelper,
        protected Currency                  $currency,
        protected Format                    $format,
        protected CurrentProduct            $currentProduct,
        protected AlgoliaConnector          $algoliaConnector,
        protected UrlHelper                 $urlHelper,
        protected FormKey                   $formKey,
        protected HttpContext               $httpContext,
        protected CoreHelper                $coreHelper,
        protected CategoryHelper            $categoryHelper,
        protected SuggestionHelper          $suggestionHelper,
        protected LandingPageHelper         $landingPageHelper,
        protected CheckoutSession           $checkoutSession,
        protected DateTime                  $date,
        protected CurrentCategory           $currentCategory,
        protected SortingTransformer        $sortingTransformer,
        protected PriceKeyResolver          $priceKeyResolver,
        protected CategoryPathProvider      $categoryPathProvider,
        Template\Context                    $context,
        array                               $data = []
    )
    {
        parent::__construct($context, $data);
    }

    /**
     * @throws NoSuchEntityException
     */
    public function getStore(): StoreInterface
    {
        return $this->_storeManager->getStore();
    }

    public function getConfigHelper(): ConfigHelper
    {
        return $this->config;
    }

    public function getCoreHelper(): CoreHelper
    {
        return $this->coreHelper;
    }

    public function getProductHelper(): ProductHelper
    {
        return $this->productHelper;
    }

    public function getCategoryHelper(): CategoryHelper
    {
        return $this->categoryHelper;
    }

    public function getSuggestionHelper(): SuggestionHelper
    {
        return $this->suggestionHelper;
    }

    public function getCatalogSearchHelper(): CatalogSearchHelper
    {
        return $this->catalogSearchHelper;
    }

    public function getPersonalizationHelper(): PersonalizationHelper
    {
        return $this->personalizationHelper;
    }

    public function getQueueHelper(): QueueHelper
    {
        return $this->queueHelper;
    }

    public function getMerchandisingStudioHelper(): MerchandisingStudioHelper
    {
        return $this->merchandisingStudioHelper;
    }

    /**
     * @throws CurrencyException|NoSuchEntityException
     */
    public function getCurrencySymbol(): ?string
    {
        return $this->currency->getCurrency($this->getCurrencyCode())->getSymbol();
    }

    /**
     * @throws NoSuchEntityException
     */
    public function getCurrencyCode(): ?string
    {
        return $this->getStore()->getCurrentCurrencyCode();
    }

    public function getPriceFormat(): array
    {
        return $this->format->getPriceFormat();
    }

    public function getGroupId()
    {
        return $this->httpContext->getValue(CustomerContext::CONTEXT_GROUP);
    }

    /**
     * @throws NoSuchEntityException
     */
    public function getPriceKey(): string
    {
        return $this->priceKeyResolver->getPriceKey($this->getStore()->getStoreId());
    }

    /**
     * @throws NoSuchEntityException
     */
    public function getStoreId(): int
    {
        return $this->getStore()->getStoreId();
    }

    public function getCurrentCategory(): CategoryInterface
    {
        return $this->currentCategory->get();
    }

    public function getCurrentProduct(): ProductInterface
    {
        return $this->currentProduct->get();
    }

    public function getLastOrder(): Order
    {
        return $this->checkoutSession->getLastRealOrder();
    }

    /**
     * @throws LocalizedException
     *
     * @return array<string, string>
     */
    public function getAddToCartParams(): array
    {
        return [
            'action' => $this->_urlBuilder->getUrl('checkout/cart/add', []),
            'formKey' => $this->formKey->getFormKey(),
            'redirectUrlParam' => ActionInterface::PARAM_NAME_URL_ENCODED,
        ];
    }

    public function getTimestamp(): int|false
    {
        return $this->date->gmtTimestamp('today midnight');
    }

    /**
     * @deprecated This function is deprecated as redirect routes must be derived on the frontend not backend
     */
    protected function getAddToCartUrl($additional = []): string
    {
        $continueUrl = $this->urlHelper->getEncodedUrl($this->_urlBuilder->getCurrentUrl());
        $urlParamName = ActionInterface::PARAM_NAME_URL_ENCODED;
        $routeParams = [
            $urlParamName => $continueUrl,
            '_secure' => $this->getRequest()->isSecure(),
        ];
        if ($additional !== []) {
            $routeParams = array_merge($routeParams, $additional);
        }

        return $this->_urlBuilder->getUrl('checkout/cart/add', $routeParams);
    }

    protected function getCurrentLandingPage(): LandingPageModel|null|false
    {
        $landingPageId = $this->getRequest()->getParam('landing_page_id');
        if (!$landingPageId) {
            return null;
        }

        return $this->landingPageHelper->getLandingPage($landingPageId);
    }
}
