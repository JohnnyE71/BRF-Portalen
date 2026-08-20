import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { SupplierService } from './supplier.service';
import { CreateSupplierDto } from './dto/create-supplier.dto';
import { ListSuppliersDto } from './dto/list-suppliers.dto';

@Controller('suppliers')
export class SupplierController {
  constructor(private readonly supplierService: SupplierService) {}

  @Get()
  list(@Query() query: ListSuppliersDto) {
    return this.supplierService.list(query);
  }

  @Post()
  create(@Body() dto: CreateSupplierDto) {
    return this.supplierService.findOrCreate(dto);
  }
}
